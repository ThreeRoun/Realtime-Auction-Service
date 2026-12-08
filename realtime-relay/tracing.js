// tracing.js
//
// relay의 OpenTelemetry 트레이스 설정 (이슈 #159).
//
// 엔진은 Redis로 이벤트를 발행할 때 payload에 traceparent(W3C 형식)를 실어 보낸다.
// relay는 그 traceparent를 부모로 삼아 "relay broadcast" 구간을 만들기 때문에,
// Tempo에서 하나의 트레이스 안에 [엔진 POST /api/bids → redis publish → relay broadcast]가 이어져 보인다.
//
// 켜는 조건: OTEL_EXPORTER_OTLP_ENDPOINT 환경변수가 있을 때만 켠다.
// 없으면(로컬에서 그냥 node server.js로 실행 등) 아무것도 보내지 않고, 아래 함수들은 빈 구간을 돌려준다.
// 그래서 트레이스 수집기(Alloy)가 없어도 relay는 평소처럼 동작한다.

const { trace, context, propagation, SpanKind, SpanStatusCode } = require('@opentelemetry/api');

const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || 'realtime-relay';
const enabled = Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);

let provider = null;

if (enabled) {
  const { NodeTracerProvider, BatchSpanProcessor } = require('@opentelemetry/sdk-trace-node');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');
  const { resourceFromAttributes } = require('@opentelemetry/resources');

  // service.name은 Pod의 app 라벨(= Loki service 라벨)과 같아야
  // Grafana에서 트레이스 → 로그로 이동할 수 있다 (k8s/base/configmap.yaml에서 realtime-relay로 설정).
  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ 'service.name': SERVICE_NAME }),
    // 구간을 모아서 한 번에 보낸다. 브로드캐스트마다 네트워크 요청을 하지 않게 하기 위함.
    // 보낼 주소는 OTEL_EXPORTER_OTLP_ENDPOINT + /v1/traces 로 exporter가 알아서 만든다.
    spanProcessors: [new BatchSpanProcessor(new OTLPTraceExporter())],
  });

  // 전역 트레이서와 W3C traceparent 해석기(propagator)를 등록한다.
  provider.register();
}

const tracer = trace.getTracer('realtime-relay');

// Redis에서 받은 이벤트 하나에 대한 "relay broadcast" 구간을 시작한다.
// eventData.traceparent가 있으면 엔진의 발행 구간을 부모로 이어 붙이고, 없으면 새 트레이스로 시작한다.
function startBroadcastSpan(eventData) {
  const carrier = {};
  if (eventData && typeof eventData.traceparent === 'string') {
    carrier.traceparent = eventData.traceparent;
  }
  const parentContext = propagation.extract(context.active(), carrier);

  return tracer.startSpan(
    `relay broadcast ${eventData?.event || 'unknown'}`,
    {
      // 메시지를 받아서 처리하는 쪽이라 CONSUMER (엔진의 redis publish는 PRODUCER)
      kind: SpanKind.CONSUMER,
      attributes: {
        'messaging.system': 'redis',
        'messaging.destination.name': 'auction_events',
        'messaging.operation.type': 'process',
      },
    },
    parentContext
  );
}

// 로그에 남길 trace_id / span_id. 로그 줄의 trace_id로 Grafana에서 해당 트레이스를 바로 열 수 있다.
// 트레이스가 꺼져 있으면 빈 객체를 돌려줘서 로그에 필드가 생기지 않게 한다.
function traceFields(span) {
  if (!enabled || !span) return {};
  const ctx = span.spanContext();
  if (!trace.isSpanContextValid(ctx)) return {};
  return { trace_id: ctx.traceId, span_id: ctx.spanId };
}

// 구간을 에러로 표시하고 예외 내용을 남긴다.
function recordError(span, err) {
  if (!span) return;
  span.recordException(err);
  span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
}

// 종료할 때 아직 안 보낸 구간을 마저 보낸다. 트레이스가 꺼져 있으면 바로 끝난다.
async function shutdownTracing() {
  if (provider) {
    await provider.shutdown();
  }
}

module.exports = { enabled, startBroadcastSpan, traceFields, recordError, shutdownTracing };
