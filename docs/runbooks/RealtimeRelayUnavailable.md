---
alert: RealtimeRelayUnavailable
severity: critical
service: realtime-relay
---

# RealtimeRelayUnavailable

## 의미와 영향

실시간 중계 엔진(`realtime-relay`)의 **Ready Pod가 2분 넘게 하나도 없다**.

- 새로 접속하는 사용자는 실시간 연결(WebSocket)을 맺지 못한다. 입찰은 되지만 현재가·마감 연장·낙찰이 화면에 실시간으로 반영되지 않는다.
- 중계 엔진의 readiness(`/readyz`)는 **Redis에 연결되어 있고 채널을 구독 중일 때만** 성공한다. 그래서 Pod가 살아 있어도 Redis가 멈추면 모든 Pod가 NotReady가 된다. 이 알람의 가장 흔한 원인은 Redis 장애다.
- 같은 원인으로 [AuctionEventPublishFailed](AuctionEventPublishFailed.md)가 함께 뜰 수 있다 (입찰이 있을 때만).

## 확인

### C1. 중계 엔진 Pod 상태 `[도구: k8s_status]`

`auction` 네임스페이스, `app=realtime-relay` Pod의 phase, Ready, 재시작 횟수, 마지막 종료 사유, 이벤트(readiness probe 실패 여부).

```bash
kubectl -n auction get pods -l app=realtime-relay -o wide
kubectl -n auction describe pod -l app=realtime-relay | grep -A3 -i "readiness\|liveness"
```

- Pod는 Running인데 Ready가 아님(readiness 실패) → C2로 (대부분 Redis)
- Pod가 재시작을 반복하거나 기동 실패 → 조치 B

### C2. Redis Pod 상태 `[도구: k8s_status]`

`app=auction-redis` Pod의 Ready와 Deployment `auction-redis`의 replica 수. 내려가 있으면 → 조치 A.

### C3. 중계 엔진 로그 `[도구: query_loki]`

```logql
{namespace="auction", service="realtime-relay"} | json | level=~"warn|error|fatal"
{namespace="auction", service="realtime-relay"} | json | event=~"redis_error|redis_subscribe_error|server_error"
```

- `redis_error`가 반복 → Redis 연결 문제 (조치 A)
- `server_error` (fatal) → 서버 기동 실패 (조치 B)

### C4. 최근 배포 이력 `[도구: rollout_history]`

`realtime-relay`에 알람 직전 새 배포가 있었는지. 새 이미지 이후부터 NotReady면 → 조치 C.

### C5. readiness 응답 직접 확인 `[사람]`

```bash
kubectl -n auction exec deploy/realtime-relay -- wget -qO- http://localhost:4000/readyz
```

`{"status":"not_ready","redis":"reconnecting",...}`이면 Redis 연결이 끊긴 것이다.

## 조치

### A. Redis 장애 → Redis 먼저 복구

- **조건**: C2에서 Redis가 내려가 있음, 또는 C3/C5에서 Redis 연결 오류
- **실행**: [AuctionEventPublishFailed](AuctionEventPublishFailed.md)의 조치 A(Redis 다시 올리기)를 따른다. Redis가 돌아오면 중계 엔진은 자동으로 다시 구독하고 Ready가 된다. 중계 엔진을 재시작할 필요는 없다.

### B. 중계 엔진 자체 기동 실패 → 로그 확인 후 재시작

- **조건**: C1에서 재시작 반복 또는 기동 실패, Redis는 정상
- **실행**:

  ```bash
  kubectl -n auction rollout restart deploy/realtime-relay
  kubectl -n auction rollout status deploy/realtime-relay --timeout=120s
  ```

- **주의**: 재시작하면 접속 중인 사용자는 끊겼다가 자동 재연결한다 (재연결 후 화면은 REST로 다시 맞춰진다).

### C. 배포 직후 발생 → 롤백

- **조건**: C4에서 알람 직전 배포가 있었고 그 이후부터 NotReady
- **실행**:

  ```bash
  kubectl -n auction rollout undo deploy/realtime-relay
  kubectl -n auction rollout status deploy/realtime-relay --timeout=120s
  ```

- **주의**: 원인 PR을 revert하는 PR을 올린다.

## 해소 확인

```promql
kube_deployment_status_replicas_available{job="kube-state-metrics", namespace="auction", deployment="realtime-relay"}
```

1 이상이 되면 RESOLVED가 온다. 브라우저에서 상품 상세 화면을 열고 다른 계정으로 입찰해 실시간 반영을 확인한다.

## 관련

- [AuctionEventPublishFailed](AuctionEventPublishFailed.md)
- 중계 엔진 헬스 엔드포인트와 로그 형식: `realtime-relay/README.md`
