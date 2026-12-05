"""search_traces / get_trace: Tempo에서 트레이스를 찾고, 한 트레이스의 구간(span) 트리를 요약한다 (이슈 #159).

알람은 지표에서 오므로 trace_id가 없다. 그래서 트레이스를 찾는 길은 두 가지다.
- search_traces: TraceQL로 알람 시간대의 에러/느린 트레이스를 찾는다.
- query_loki 결과의 trace_id: 에러 로그가 찍힌 요청의 트레이스를 바로 연다.
찾은 trace_id는 get_trace로 열어 어느 구간(HTTP, DB, Redis 발행 ...)에서 실패/지연됐는지 본다.
"""
import base64
import binascii
import re
import time

from . import http
from .http import ToolError
from .timefmt import kst

MAX_QUERY_LENGTH = 500
MAX_MINUTES = 180
MAX_TRACES = 20
SPANS_PER_SET = 3          # 트레이스마다 조건에 맞은 span을 몇 개까지 받을지 (Tempo spss)
MAX_SPANS = 60             # get_trace 트리에 보여 줄 span 수 (에러 span은 따로 모두 보여 준다)
NAME_LIMIT = 80
VALUE_LIMIT = 120
_TRACE_ID = re.compile(r"^[0-9a-f]{1,32}$")

# 트리에 함께 보여 줄 속성 (OTel semantic conventions, 구버전 이름 포함)
_KEY_ATTRIBUTES = (
    "http.request.method", "http.method", "http.route", "url.path", "http.target",
    "http.response.status_code", "http.status_code",
    "db.system", "db.operation", "db.operation.name", "db.sql.table", "db.statement", "db.query.text",
    "messaging.system", "messaging.destination.name",
    "server.address", "error.type",
)


def _clip(text: str, size: int) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= size else text[:size] + "…"


def _value(value: dict):
    """OTLP JSON의 AnyValue({"stringValue": "x"} 등)를 값으로"""
    if not isinstance(value, dict):
        return value
    for key in ("stringValue", "intValue", "doubleValue", "boolValue"):
        if key in value:
            return value[key]
    if "arrayValue" in value:
        return [_value(v) for v in value["arrayValue"].get("values", [])]
    return None


def _attributes(items) -> dict:
    return {item.get("key"): _value(item.get("value")) for item in items or [] if isinstance(item, dict)}


def _hex_id(value) -> str:
    """Tempo JSON은 trace/span ID를 base64로 줄 때가 있다. 비교와 표시를 위해 16진수로 맞춘다."""
    text = str(value or "")
    if re.fullmatch(r"[0-9a-fA-F]{16}|[0-9a-fA-F]{32}", text):
        return text.lower()
    try:
        return base64.b64decode(text, validate=True).hex()
    except (binascii.Error, ValueError):
        return text


def _ms(nanos) -> float:
    try:
        return int(nanos) / 1e6
    except (TypeError, ValueError):
        return 0.0


def _duration(ms: float) -> str:
    return f"{ms / 1000:.2f}s" if ms >= 1000 else f"{ms:.1f}ms" if ms < 10 else f"{ms:.0f}ms"


def normalize_trace_id(trace_id: str) -> str:
    value = (trace_id or "").strip().lower().replace("-", "")
    if not _TRACE_ID.match(value):
        raise ToolError("trace_id는 16진수 32자여야 함 (로그의 trace_id 값, 또는 search_traces 결과의 trace_id)")
    return value.rjust(32, "0")


def search(base_url: str, traceql: str, minutes: int = 30, limit: int = 10) -> str:
    traceql = (traceql or "").strip()
    if not traceql:
        raise ToolError("traceql이 비어 있음")
    if len(traceql) > MAX_QUERY_LENGTH:
        raise ToolError(f"traceql이 너무 김 (최대 {MAX_QUERY_LENGTH}자)")
    if not traceql.startswith("{"):
        raise ToolError('TraceQL은 { 조건 }으로 시작해야 함, 예: {resource.service.name="auction-engine" && status=error}')
    minutes = max(1, min(int(minutes), MAX_MINUTES))
    limit = max(1, min(int(limit), MAX_TRACES))
    end = time.time()
    body = http.get_json(f"{base_url}/api/search", {
        "q": traceql, "start": f"{end - minutes * 60:.0f}", "end": f"{end:.0f}",
        "limit": str(limit), "spss": str(SPANS_PER_SET)}, timeout=15.0)

    traces = body.get("traces") or []
    # 최신순 (Tempo는 순서를 보장하지 않는다)
    traces = sorted(traces, key=lambda t: int(t.get("startTimeUnixNano") or 0), reverse=True)[:limit]
    header = (f"최근 {minutes}분, 트레이스 {len(traces)}개 (최신순"
              f"{', 상한 도달 - 조건이나 기간을 좁혀서 다시 조회' if len(traces) == limit else ''})")
    if not traces:
        return header + "\n(결과 없음 - 서비스 이름/조건이 맞는지, 해당 기간에 요청이 있었는지 확인)"

    lines = [header]
    for trace in traces:
        started = int(trace.get("startTimeUnixNano") or 0) / 1e9
        root = f"{trace.get('rootServiceName') or '?'}: {_clip(trace.get('rootTraceName') or '?', NAME_LIMIT)}"
        duration = trace.get("durationMs")
        took = _duration(float(duration)) if duration is not None else "?"
        # Tempo 검색 결과는 trace_id 앞의 0을 빼고 줄 때가 있다. 로그의 trace_id(32자)와 같게 맞춘다
        trace_id = str(trace.get("traceID") or "?").lower().rjust(32, "0")
        lines.append(f"- {kst(started, with_date=False) if started else '?'} trace_id={trace_id} "
                     f"[{root}] {took}")
        # 조건에 맞은 span (Tempo 버전에 따라 spanSets 또는 spanSet)
        span_sets = trace.get("spanSets") or ([trace["spanSet"]] if trace.get("spanSet") else [])
        for span_set in span_sets[:1]:
            spans = span_set.get("spans") or []
            matched = span_set.get("matched", len(spans))
            parts = []
            for span in spans[:SPANS_PER_SET]:
                attrs = _attributes(span.get("attributes"))
                extra = ", ".join(f"{k}={_clip(v, 60)}" for k, v in attrs.items()
                                  if k not in ("service.name",) and v not in (None, ""))
                text = f"{_clip(span.get('name') or '?', NAME_LIMIT)} {_duration(_ms(span.get('durationNanos')))}"
                parts.append(text + (f" ({extra})" if extra else ""))
            if parts:
                lines.append(f"  맞은 span {matched}개: " + " / ".join(parts))
    lines.append("(상세 구간은 get_trace로, 관련 로그는 query_loki에서 |= \"<trace_id>\"로 찾는다)")
    return "\n".join(lines)


def _resource_spans(body: dict) -> list:
    """/api/traces 응답 형식 차이 흡수: {"batches": [...]}, {"resourceSpans": [...]}, {"trace": {...}}"""
    if isinstance(body.get("trace"), dict):
        body = body["trace"]
    return body.get("batches") or body.get("resourceSpans") or []


def _spans(body: dict) -> list[dict]:
    spans = []
    for batch in _resource_spans(body):
        resource = _attributes((batch.get("resource") or {}).get("attributes"))
        service = resource.get("service.name") or "?"
        scopes = batch.get("scopeSpans") or batch.get("instrumentationLibrarySpans") or []
        for scope in scopes:
            for span in scope.get("spans") or []:
                start = int(span.get("startTimeUnixNano") or 0)
                end = int(span.get("endTimeUnixNano") or start)
                status = span.get("status") or {}
                code = str(status.get("code", ""))
                attrs = _attributes(span.get("attributes"))
                exceptions = []
                for event in span.get("events") or []:
                    if event.get("name") == "exception":
                        event_attrs = _attributes(event.get("attributes"))
                        exceptions.append(f"{event_attrs.get('exception.type', '')}: "
                                          f"{event_attrs.get('exception.message', '')}".strip(": "))
                spans.append({
                    "id": _hex_id(span.get("spanId")),
                    "parent": _hex_id(span.get("parentSpanId")) if span.get("parentSpanId") else "",
                    "service": service,
                    "name": span.get("name") or "?",
                    "kind": str(span.get("kind", "")).replace("SPAN_KIND_", "").lower(),
                    "start": start, "end": end,
                    "error": code in ("STATUS_CODE_ERROR", "2"),
                    "status_message": status.get("message") or "",
                    "attrs": attrs, "exceptions": exceptions,
                })
    return spans


def _describe(span: dict, trace_start: int) -> str:
    offset = _ms(span["start"] - trace_start)
    text = (f"[{span['service']}] {_clip(span['name'], NAME_LIMIT)}"
            f"{' (' + span['kind'] + ')' if span['kind'] and span['kind'] not in ('internal', 'unspecified') else ''}"
            f" {_duration(_ms(span['end'] - span['start']))} (+{_duration(offset)})")
    attrs = [f"{k}={_clip(span['attrs'][k], VALUE_LIMIT)}" for k in _KEY_ATTRIBUTES
             if span["attrs"].get(k) not in (None, "")]
    if attrs:
        text += " " + ", ".join(attrs)
    if span["error"]:
        reason = span["status_message"] or (span["exceptions"][0] if span["exceptions"] else "")
        text += f" ❌ ERROR{': ' + _clip(reason, VALUE_LIMIT * 2) if reason else ''}"
    return text


def get(base_url: str, trace_id: str) -> str:
    trace_id = normalize_trace_id(trace_id)
    try:
        body = http.get_json(f"{base_url}/api/traces/{trace_id}", timeout=15.0)
    except ToolError as exc:
        if "404" in str(exc):
            raise ToolError(f"트레이스 없음 ({trace_id}) - 보관 기간(7일)이 지났거나 아직 저장 전일 수 있음") from None
        raise
    spans = _spans(body)
    if not spans:
        raise ToolError(f"트레이스 없음 ({trace_id})")

    trace_start = min(s["start"] for s in spans)
    trace_end = max(s["end"] for s in spans)
    services = sorted({s["service"] for s in spans})
    errors = [s for s in spans if s["error"]]
    lines = [f"trace_id={trace_id}, 시작 {kst(trace_start / 1e9)}, 전체 {_duration(_ms(trace_end - trace_start))}, "
             f"span {len(spans)}개, 에러 span {len(errors)}개, 서비스: {', '.join(services)}"]

    if errors:
        lines.append("에러 span:")
        for span in sorted(errors, key=lambda s: s["start"])[:10]:
            lines.append(f"- {_describe(span, trace_start)}")
            for exception in span["exceptions"][:2]:
                lines.append(f"    예외: {_clip(exception, VALUE_LIMIT * 2)}")

    # 부모-자식 트리 (부모가 이 트레이스에 없는 span은 최상위로)
    ids = {s["id"] for s in spans}
    children: dict[str, list[dict]] = {}
    for span in spans:
        children.setdefault(span["parent"] if span["parent"] in ids else "", []).append(span)
    for group in children.values():
        group.sort(key=lambda s: s["start"])

    lines.append("구간 트리 (시작순, 괄호 안 +는 트레이스 시작부터의 시각):")
    shown = 0
    stack = [(span, 0) for span in reversed(children.get("", []))]
    while stack and shown < MAX_SPANS:
        span, depth = stack.pop()
        lines.append(f"{'  ' * depth}- {_describe(span, trace_start)}")
        shown += 1
        stack.extend((child, depth + 1) for child in reversed(children.get(span["id"], [])))
    if shown < len(spans):
        lines.append(f"…(span {len(spans) - shown}개 생략 - 에러 span은 위에 모두 표시)")
    lines.append(f'(관련 로그: query_loki에서 {{namespace="auction"}} |= "{trace_id}")')
    return "\n".join(lines)
