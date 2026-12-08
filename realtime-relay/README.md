# 📡 Realtime Relay Engine (실시간 중계 엔진)

경매 상품별 접속자를 방(Room) 단위로 격리 관리하고, 경매 엔진(A)에서 Redis Pub/Sub으로 발행된 입찰 이벤트를 해당 방의 모든 웹소켓 클라이언트(C)에게 실시간으로 브로드캐스트하는 Node.js 기반 중계 서버입니다.

---

## 🛠 Tech Stack

- **Runtime:** Node.js (v20+)
- **WebSocket:** `ws` (RFC 6455 표준 순수 WebSocket)
- **Pub/Sub Client:** `ioredis`
- **Logging:** `pino` (JSON 로그, Loki·Grafana에서 검색·집계)
- **Tracing:** OpenTelemetry Node SDK (엔진 트레이스에 이어 붙임, Tempo에서 확인)

---

## 🔌 WebSocket Connection Specification

### 1. 접속 엔드포인트 (Client → Server)

접속 목적에 따라 두 가지 방식으로 연결합니다.

| 용도 | URL | 수신 이벤트 |
| --- | --- | --- |
| 상품 상세 화면 | `ws://{HOST}:{PORT}?productId={상품 UUID}` | 해당 상품의 이벤트 (원본 그대로) |
| 상품 목록 화면 | `ws://{HOST}:{PORT}?scope=lobby` | 모든 상품의 이벤트 (필요한 필드만) |

- `productId`와 `scope=lobby`가 모두 없으면 서버가 `1008` 코드로 연결을 종료합니다.

### 2. 접속 성공 응답 (Server → Client)

소켓 연결 수립 즉시 전달되는 최초 메시지입니다.

```json
{
  "event": "connected",
  "message": "{productId}번 경매 방 접속 성공"
}
```

로비로 접속한 경우 `message`는 `"경매 로비 접속 성공"`입니다.

---

## 📦 Broadcast Event Specification (Server → Client)

경매 엔진(A)이 Redis `auction_events` 채널로 발행한 메시지를, 중계 서버가 해당 `product_id` 방의 클라이언트들에게 **원문 그대로(pass-through)** 전달합니다. 이벤트 종류는 `event` 필드로 구분합니다.

> 시각 필드는 타임존 정보가 없는 ISO-8601 형식(`LocalDateTime`)입니다. 예: `2026-10-07T12:00:00`

### 1. `bid_placed` (입찰 성공 시)

```json
{
  "event": "bid_placed",
  "product_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "current_price": 75000,
  "bidder_id": "11111111-1111-1111-1111-111111111111",
  "bid_at": "2026-10-07T12:00:00"
}
```

### 2. `auction_extended` (마감 연장 시)

안티 스나이핑(마감 직전 입찰)으로 마감 시각이 연장되었을 때 발생합니다.

```json
{
  "event": "auction_extended",
  "product_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "new_end_at": "2026-10-07T12:05:00"
}
```

### 3. `auction_closed` (마감 확정 시)

유찰된 경우 `winner_id`와 `final_price`는 `null`일 수 있습니다.

```json
{
  "event": "auction_closed",
  "product_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "winner_id": "11111111-1111-1111-1111-111111111111",
  "final_price": 75000
}
```

### 4. `auction_cancelled` (판매자가 경매를 취소했을 때)

판매자는 유효 입찰이 없는 경매만 취소할 수 있습니다. 취소된 경매는 상태가 `CANCELLED`가 되고 더 이상 입찰할 수 없습니다.

```json
{
  "event": "auction_cancelled",
  "product_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6"
}
```

### 5. `bid_cancelled` (입찰이 취소됐을 때)

입찰자가 자신의 입찰을 취소했을 때 발생합니다. `current_price`와 `bidder_id`는 **취소를 반영한 값**입니다.
최고 입찰이 취소되면 직전 유효 입찰로 되돌아간 현재가와 그 입찰자이고, 되돌릴 입찰이 없으면 시작가와 `null`입니다.
`cancelled_bid_ids`에는 직접 취소된 입찰뿐 아니라, 되돌리는 과정에서 크레딧 부족으로 건너뛰며 취소된 입찰도 들어갑니다.

```json
{
  "event": "bid_cancelled",
  "product_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "current_price": 30000,
  "bidder_id": "11111111-1111-1111-1111-111111111111",
  "cancelled_bid_ids": ["22222222-2222-2222-2222-222222222222"]
}
```

### 6. 로비 이벤트 (`scope=lobby` 접속 시)

로비는 모든 상품의 이벤트를 받으며, 목록 화면에 필요한 필드만 전달합니다.
`bidder_id`, `bid_at`, `winner_id`는 포함되지 않습니다.

| 이벤트 | 포함 필드 |
| --- | --- |
| `bid_placed` | `event`, `product_id`, `current_price` |
| `auction_extended` | `event`, `product_id`, `new_end_at` |
| `auction_closed` | `event`, `product_id`, `final_price` |
| `auction_cancelled` | `event`, `product_id` |
| `bid_cancelled` | `event`, `product_id`, `current_price` |

```json
{
  "event": "bid_placed",
  "product_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "current_price": 75000
}
```

---

## 🚀 Local Run (로컬 실행 방법)

### 환경 변수

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `4000` | WebSocket 서버 포트 |
| `REDIS_HOST` | `localhost` | Redis 호스트 (컨테이너 환경에서는 compose가 `auction-redis`로 지정) |
| `REDIS_PORT` | `6379` | Redis 포트 |
| `LOG_LEVEL` | `info` | 로그 레벨 (`debug`, `info`, `warn`, `error`) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | (없음) | 트레이스를 보낼 OTLP 주소 (예: `http://localhost:4318`). 없으면 트레이스를 끈다 |
| `OTEL_SERVICE_NAME` | `realtime-relay` | 트레이스의 서비스 이름. Loki `service` 라벨과 같아야 트레이스 ↔ 로그 이동이 된다 |

### 실행 방법

```bash
# 1. 프로젝트 루트에서 Redis 컨테이너 기동
docker compose up -d redis

# 2. 의존성 설치
cd realtime-relay && npm ci

# 3. 서버 구동 (로그를 사람이 읽기 쉬운 형태로 출력)
npm run dev
```

`Redis 채널 구독 완료` 로그가 보이면 정상입니다.
`node server.js`(또는 `npm start`)로 실행하면 로그가 JSON 한 줄씩 그대로 출력되며, 컨테이너에서는 이 형식으로 실행됩니다.

### 단독 동작 확인

```bash
# 터미널 A: 클라이언트 접속
npx wscat -c "ws://localhost:4000?productId=test-room"

# 터미널 B: 테스트 이벤트 발행 → (integer) 1 이 나와야 정상
docker exec -it auction-redis redis-cli PUBLISH auction_events \
  '{"event":"bid_placed","product_id":"test-room","current_price":55000,"bidder_id":"tester","bid_at":"2026-10-07T12:00:00"}'
```

### 로그 형식

로그는 한 줄에 하나의 JSON으로 출력되며, `event` 필드로 로그 종류를 구분합니다.
레벨(`level`)은 대문자, 메시지 필드는 `message`로 경매 엔진 로그와 같은 이름을 씁니다.

```json
{"level":"INFO","time":"2026-11-07T01:54:04.254Z","service":"realtime-relay","event":"broadcast","auction_event":"bid_placed","product_id":"product-A","sent":2,"lobby_sent":1,"message":"이벤트 중계"}
```

| `event` | 레벨 | 주요 필드 | 의미 |
| --- | --- | --- | --- |
| `server_start` | INFO | `port` | 포트가 열리고 서버 시작 |
| `server_error` | FATAL | `reason`, `port`, `err` | 서버 시작 실패 (예: 포트 충돌) 후 종료 |
| `redis_connect` / `redis_subscribe` | INFO | `host`, `channel` | Redis 연결·구독 완료 |
| `redis_error` / `redis_subscribe_error` | ERROR | `err` | Redis 연결·구독 실패 |
| `connect` / `disconnect` | INFO | `room`, `room_type`, `members` | 클라이언트 접속·해제 (`members`는 처리 후 방 인원) |
| `connect_rejected` | WARN | `reason` | 방 정보 없는 접속 차단 (1008) |
| `room_delete` | INFO | `room`, `room_type` | 빈 방 정리 |
| `broadcast` | INFO | `auction_event`, `product_id`, `sent`, `lobby_sent`, `trace_id` | 이벤트 중계 (접속자가 없어도 0으로 기록). `trace_id`는 트레이스가 켜져 있을 때만 |
| `event_invalid` | WARN | `reason`, `auction_event` | 상품 ID가 없는 이벤트 |
| `event_parse_error` | ERROR | `err` | JSON이 아닌 이벤트 |
| `heartbeat_terminate` | WARN | - | 응답 없는 소켓 강제 종료 |
| `socket_error` | ERROR | `room`, `err` | 개별 소켓 에러 |
| `shutdown_start` / `shutdown_ws_closed` / `shutdown_complete` | INFO | - | 정상 종료 과정 |

Grafana(Loki)에서는 `| json`으로 필드를 꺼내 집계할 수 있습니다.

```logql
# 분당 이벤트 중계 횟수
sum(count_over_time({service="realtime-relay"} | json | __error__="" | event="broadcast" [1m]))

# 분당 상품 방 전달 인원 합계
sum(sum_over_time({service="realtime-relay"} | json | __error__="" | event="broadcast" | unwrap sent [1m]))

# 이벤트 종류별 횟수
sum by (event) (count_over_time({service="realtime-relay"} | json | __error__="" [5m]))
```

`| __error__=""`는 JSON이 아닌 로그 줄(이전 형식 로그, 비정상 종료 시 출력 등)을 집계에서 제외합니다.

### 트레이스 (OpenTelemetry)

엔진은 Redis로 이벤트를 발행할 때 payload에 `traceparent`를 실어 보냅니다.
relay는 이 값을 부모로 삼아 이벤트마다 `relay broadcast <이벤트>` 구간(CONSUMER)을 만들기 때문에,
Tempo에서 한 트레이스 안에 엔진의 `POST /api/bids` → `redis publish auction_events` → relay 중계가 이어져 보입니다.

- 구간 속성: `auction.product_id`, `relay.sent`(상품 방 전달 인원), `relay.lobby_sent`(로비 전달 인원)
- `broadcast` 로그에 같은 `trace_id` / `span_id`가 남아 Loki 로그 줄에서 트레이스로 바로 이동할 수 있습니다.
- `OTEL_EXPORTER_OTLP_ENDPOINT`가 없으면 아무것도 보내지 않으므로, 수집기(Alloy) 없이 실행해도 동작은 같습니다.
- 로컬: 로그 스택과 함께 띄우면(`docker-compose.logging.yml`) 자동으로 켜집니다. k8s: `k8s/base/configmap.yaml`에 이미 설정돼 있습니다.

```bash
# 로컬에서 직접 실행하면서 로그 스택의 Alloy로 보낼 때
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 npm run dev
```

### ⚠️ Troubleshooting

- **PUBLISH 결과가 `(integer) 0`이고 이벤트가 오지 않음**
  Mac에 Homebrew 등으로 설치한 Redis가 켜져 있으면, `localhost:6379` 연결이 도커 Redis가 아닌 로컬 Redis로 갑니다. `lsof -nP -iTCP:6379 -sTCP:LISTEN`으로 `redis-server`가 보이면 `brew services stop redis`로 끈 뒤 relay(와 엔진)를 재시작하세요.
- **`❌ [Redis 연결 오류]`가 반복됨**
  Redis 컨테이너가 실행 중인지 확인하세요(`docker compose up -d redis`). 다른 호스트의 Redis를 쓰려면 `REDIS_HOST`로 지정하세요.
- **`4000번 포트가 이미 사용 중입니다` (FATAL)**
  `docker compose up`으로 띄운 `realtime-relay` 컨테이너가 4000 포트를 쓰고 있을 수 있습니다. `docker compose stop realtime-relay` 후 다시 실행하세요.
  