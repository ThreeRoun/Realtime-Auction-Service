// realtime-relay/load-test/bid_load.mjs
// k6 입찰 API(HTTP) 부하 테스트: 여러 사용자가 같은 상품들에 동시에 입찰할 때
// 입찰 API 응답 시간(p95/p99)과 응답 코드 분포를 측정하고, 알람(BidEndpointLatencyHigh,
// DbConnectionPoolSaturated/AcquireTimeout 등)과 트리아지 봇이 반응하는지 확인한다.
//
// 실행 예시 (서버 기준, 프론트 nginx를 거쳐 /api로 들어간다):
//   k6 run -e BASE_URL=http://163.239.77.78 load-test/bid_load.mjs
//   k6 run -e BASE_URL=http://localhost:3000 -e VUS=50 -e PRODUCTS=2 load-test/bid_load.mjs
//
// setup 단계에서 판매자 1명, 테스트 상품 PRODUCTS개(30분 뒤 마감), 입찰자 VUS명을 새로 만든다.
// 가입마다 크레딧 500,000이 지급되므로, 상품 시작가는 낮게(1,000원), 입찰 단위는 작게(100원) 둔다.
import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const VUS = Number(__ENV.VUS || 100);
// 입찰은 안 하고 상세 화면만 보고 있는 관전자 수 (웹소켓으로 실시간 이벤트 수신)
const VIEWERS = Number(__ENV.VIEWERS || 300);
const WS_URL = BASE_URL.replace(/^http/, 'ws') + '/ws';
const PRODUCTS = Number(__ENV.PRODUCTS || 3);
const RUN_ID = Date.now().toString(36); // 테스트마다 계정·상품 이름이 겹치지 않게

// 입찰 응답 시간만 따로 모은다 (상품 조회 요청과 섞이지 않게)
const bidDuration = new Trend('bid_duration', true);
// 응답 코드별 입찰 결과 (201 성공(진 입찰 포함), 429 쿨다운, 5xx 장애)
const bidStatus = new Counter('bid_status');
// 관전자가 받은 실시간 입찰 이벤트 수 (입찰 성공 수 × 관전자 수에 가까워야 유실이 없는 것)
const wsBidEvents = new Counter('ws_bid_events');

export const options = {
  setupTimeout: '5m',
  scenarios: {
    // 관전자: 테스트 내내 상품 상세 화면을 열어 둔 사용자
    viewers: {
      executor: 'constant-vus',
      vus: VIEWERS,
      duration: '5m30s',
      exec: 'viewer',
    },
    // 입찰자: 실제 경매처럼 10초 간격으로 계속 입찰하는 사용자
    bidders: {
      executor: 'ramping-vus',
      exec: 'bidder',
      startVUs: 0,
      stages: [
        { duration: '1m', target: VUS }, // 1분 동안 VUS명까지 증가
        { duration: '4m', target: VUS }, // 4분 유지 (알람 for: 3m을 넘기도록)
        { duration: '30s', target: 0 },
      ],
    },
  },
  thresholds: {
    // 알람 기준(입찰 p99 500ms)과 같은 기준으로 통과 여부를 표시한다
    bid_duration: ['p(99)<500'],
  },
};

const json = { headers: { 'Content-Type': 'application/json' } };

function signupAndLogin(username) {
  const password = 'loadtest1234';
  http.post(`${BASE_URL}/api/users`, JSON.stringify({
    username, email: `${username}@loadtest.local`, password,
  }), json);
  const res = http.post(`${BASE_URL}/api/login`, JSON.stringify({ username, password }), json);
  return res.json('accessToken');
}

function kstAfterMinutes(minutes) {
  // 서버는 한국 시각(시간대 표시 없음) 기준이라 KST로 만들어 보낸다
  const d = new Date(Date.now() + 9 * 3600 * 1000 + minutes * 60 * 1000);
  return d.toISOString().slice(0, 19);
}

export function setup() {
  const sellerToken = signupAndLogin(`lt_seller_${RUN_ID}`);
  const auth = { headers: { ...json.headers, Authorization: `Bearer ${sellerToken}` } };

  const productIds = [];
  for (let i = 0; i < PRODUCTS; i++) {
    const res = http.post(`${BASE_URL}/api/products`, JSON.stringify({
      title: `[부하테스트 ${RUN_ID}] 상품 ${i + 1}`,
      description: 'k6 입찰 부하 테스트용 상품',
      startingPrice: 1000,
      bidUnit: 100,
      endAt: kstAfterMinutes(30),
    }), auth);
    check(res, { '상품 등록 성공': (r) => r.status === 201 || r.status === 200 });
    productIds.push(res.json('id'));
  }

  const tokens = [];
  for (let i = 0; i < VUS; i++) {
    tokens.push(signupAndLogin(`lt_${RUN_ID}_${i}`));
  }
  return { productIds, tokens };
}

export function bidder(data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const productId = data.productIds[(__VU - 1) % data.productIds.length];
  const auth = { headers: { ...json.headers, Authorization: `Bearer ${token}` } };

  // 현재가를 읽고 "현재가 + 입찰 단위"로 입찰한다. 같은 상품에 여러 명이 동시에 입찰하므로
  // 늦게 도착한 요청은 201로 응답하지만 "진 입찰"(is_valid=false)로 기록되고, 실시간 이벤트는 발행되지 않는다.
  const product = http.get(`${BASE_URL}/api/products/${productId}`, auth);
  const amount = product.json('currentPrice') + product.json('bidUnit');

  const res = http.post(`${BASE_URL}/api/bids`, JSON.stringify({ productId, amount }), {
    ...auth,
    tags: { name: 'POST /api/bids' },
  });
  bidDuration.add(res.timings.duration);
  bidStatus.add(1, { status: String(res.status) });
  check(res, { '5xx 아님': (r) => r.status < 500 });

  // 같은 사용자는 10초 안에 다시 입찰할 수 없다(쿨다운). 쿨다운에 걸리지 않게 기다린다.
  sleep(10 + Math.random());
}

export function viewer(data) {
  const productId = data.productIds[(__VU - 1) % data.productIds.length];
  ws.connect(`${WS_URL}?productId=${productId}`, {}, (socket) => {
    socket.on('message', (msg) => {
      if (JSON.parse(msg).event === 'bid_placed') wsBidEvents.add(1);
    });
    // 시나리오가 끝날 때까지 연결을 유지한다
    socket.setTimeout(() => socket.close(), 5 * 60 * 1000);
  });
}
