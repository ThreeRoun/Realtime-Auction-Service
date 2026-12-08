---
alert: AuctionEventPublishFailed
severity: critical
service: auction-engine
---

# AuctionEventPublishFailed

## 의미와 영향

경매 엔진이 최근 5분 동안 **3건 이상 Redis로 실시간 이벤트를 발행하지 못했다** (`auction_event_publish_failed_total`).

- 입찰/연장/마감은 **DB에 정상 반영**됐다. 이벤트는 DB 커밋 뒤에 발행하기 때문이다.
- 하지만 그 이벤트는 **유실**되어 다른 사용자 화면에 실시간으로 반영되지 않는다 (새로고침하면 DB 기준 값이 보인다).
- 발행할 때마다 Redis 타임아웃(1초)을 기다리므로 **입찰 응답도 약 1초 느려진다**.
- 원인은 대부분 **Redis가 멈췄거나 연결할 수 없는 상태**다. 같은 원인으로 [RealtimeRelayUnavailable](RealtimeRelayUnavailable.md)이 함께 뜰 수 있다.

## 확인

### C1. 실패 추이와 이벤트 종류 `[도구: query_prometheus]`

```promql
sum by (event) (increase(auction_event_publish_failed_total{application="auction-engine"}[5m]))
sum(rate(http_server_requests_seconds_count{application="auction-engine", method="POST", uri="/api/bids"}[5m]))
```

입찰 요청이 이어지는 동안 실패가 계속 늘고 있으면 장애가 진행 중이다.

### C2. Redis Pod 상태 `[도구: k8s_status]`

`auction` 네임스페이스, `app=auction-redis` Pod의 phase, Ready, 재시작 횟수, 마지막 종료 사유. Deployment `auction-redis`의 replica 수(0으로 내려가 있지 않은지).

```bash
kubectl -n auction get deploy auction-redis
kubectl -n auction get pods -l app=auction-redis -o wide
```

- Pod가 없거나 replica가 0 → 조치 A
- Pod가 재시작을 반복(OOMKilled 등) → 조치 B

### C3. 엔진과 중계 엔진의 Redis 오류 로그 `[도구: query_loki]`

```logql
{namespace="auction", service="auction-engine"} |= "이벤트 발행 실패"
{namespace="auction", service="auction-engine"} |~ "Cannot reconnect|Redis command timed out"
{namespace="auction", service="realtime-relay"} | json | event=~"redis_error|redis_subscribe_error"
```

두 서비스가 **같은 시각부터 auction-redis에 대해서만** 실패하면 Redis 쪽 원인이다. 엔진만 실패하면 엔진의 연결 설정이나 배포 직후 문제를 의심한다.

### C4. 실패한 입찰 요청의 트레이스 `[사람]`

C3의 `이벤트 발행 실패` 로그 줄에 있는 `trace_id`로 Grafana(Explore → Tempo)에서 트레이스를 연다.
`redis publish auction_events` 구간이 약 1초에 에러로 표시되면, 지연과 실패가 모두 Redis 발행 구간에서 난 것이다.

### C5. 최근 배포 이력 `[도구: rollout_history]`

`auction-redis`, `auction-engine`에 알람 직전 새 배포가 있었는지.

## 조치

### A. Redis가 내려가 있음 → 다시 올리기

- **조건**: C2에서 `auction-redis` replica가 0이거나 Ready Pod가 없음
- **실행**:

  ```bash
  kubectl -n auction scale deploy/auction-redis --replicas=1
  kubectl -n auction rollout status deploy/auction-redis --timeout=120s
  ```

- **주의**: 누군가 테스트로 내렸을 수 있다. 팀 채널에서 먼저 확인한다. Redis가 돌아오면 엔진과 중계 엔진은 자동으로 다시 연결·구독한다.

### B. Redis가 재시작을 반복함 → 원인 확인 후 담당자와 상의

- **조건**: C2에서 재시작 반복, 마지막 종료 사유가 OOMKilled 등
- **실행**: `kubectl -n auction describe pod -l app=auction-redis`의 Events와 직전 로그를 확인해 팀 채널에 공유한다. 리소스 제한 변경은 DevOps 담당과 상의한 뒤 진행한다.

### C. Redis는 정상인데 엔진만 실패 → 엔진 재시작

- **조건**: C2에서 Redis Ready, C3에서 중계 엔진은 정상 구독 중이고 엔진에만 오류가 이어짐
- **실행**:

  ```bash
  kubectl -n auction rollout restart deploy/auction-engine
  kubectl -n auction rollout status deploy/auction-engine --timeout=300s
  ```

- **주의**: 롤링 재시작이라 replica가 2개면 서비스는 유지된다. 배포 직후라면 C5를 보고 [AuctionEngineDown](AuctionEngineDown.md)의 롤백 절차를 따른다.

## 해소 확인

```promql
sum(increase(auction_event_publish_failed_total{application="auction-engine"}[5m]))
```

3 미만이 되면 RESOLVED가 온다. 입찰 후 다른 브라우저에서 현재가가 새로고침 없이 바뀌는지 확인한다.
장애 동안 유실된 이벤트는 다시 보내지 않으므로, 사용자는 새로고침하면 최신 값을 본다 (중계 엔진 재연결 시에도 화면이 REST로 다시 맞춰진다).

## 관련

- [RealtimeRelayUnavailable](RealtimeRelayUnavailable.md)
- 설계: `auction-engine/docs/bid-api.md` (Redis 장애 시 동작)
