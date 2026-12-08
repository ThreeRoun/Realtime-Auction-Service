# 📈 Load Test (부하 테스트)

[k6](https://k6.io/)로 한 상품 방에 다수의 가상 사용자를 접속시키고,
입찰 이벤트가 전원에게 전달되는지와 발행 → 수신 지연을 측정합니다.

## 실행 방법

```bash
# 1. Redis와 relay 실행 (realtime-relay/README.md의 Local Run 참고)

# 2. 부하 테스트 시작 (기본 2,000명, VUS로 조절 가능)
# (realtime-relay 폴더에서 실행)
k6 run -e PRODUCT_ID=test-product load-test/ws_test.mjs

# 3. 접속자가 다 찬 뒤(약 20초 후) 다른 터미널에서 테스트 이벤트 발행
node publish.js test-product 5 1000
```

`publish.js`의 인자는 `<상품 ID> [발행 횟수=5] [간격(ms)=1500]`입니다.
실제 경매 엔진으로 테스트할 때는 `PRODUCT_ID`에 진행 중인 상품의 UUID를 넣고, UI에서 입찰하면 됩니다.

## 결과 지표

| 지표 | 의미 |
| --- | --- |
| `checks` | 연결 성공(101), 환영 메시지, 입찰 이벤트 수신 검증 결과 |
| `ws_msgs_received` | 수신한 전체 메시지 수 (환영 메시지 + 입찰 이벤트) |
| `broadcast_latency` | `publish.js` 발행부터 k6 수신까지 걸린 시간 (avg, p95 등) |

- `broadcast_latency`는 `publish.js`가 넣는 테스트 전용 필드 `sent_at`으로 계산하므로,
  경매 엔진의 실제 이벤트로 테스트할 때는 측정되지 않습니다.
- 발행과 수신의 시계를 비교하므로, `publish.js`와 k6를 같은 머신에서 실행해야 정확합니다.

## 입찰 API 지속 부하 테스트 (bid_load.mjs)

입찰자와 관전자가 몇 분 동안 이어서 사용하는 상황을 만들어, 입찰 API 지연과 실시간 전달, 알람 반응을 확인합니다.

```bash
# realtime-relay 폴더에서 실행
k6 run -e BASE_URL=http://localhost:3000 load-test/bid_load.mjs
```

| 옵션 | 기본값 | 의미 |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:3000` | 프론트(nginx) 주소. `/api`, `/ws`로 엔진과 중계 엔진에 연결 |
| `VUS` | `100` | 입찰자 수 (10초 쿨다운에 맞춰 10초마다 입찰) |
| `VIEWERS` | `300` | 관전자 수 (웹소켓으로 상세 화면만 보고 있는 사용자) |
| `PRODUCTS` | `3` | 테스트 상품 수 |

- 시작할 때 판매자 1명, 상품, 입찰자 계정을 새로 만듭니다 (`lt_`, `[부하테스트]`로 시작, DB에 남음).
- 결과 지표: `bid_duration`(입찰 응답 시간, p99 500ms 기준), `bid_status`(응답 코드별 건수), `ws_bid_events`(관전자가 받은 입찰 이벤트 수)
