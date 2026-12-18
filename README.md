# BidLive

크레딧으로 참여하는 실시간 경매 서비스. **팀 삼세판**의 DevOps 협업 프로젝트입니다 (2026.9 ~ 2026.12).

상품 하나에 여러 사용자가 동시에 입찰하고, 마감 시점의 최고가 입찰자가 낙찰받습니다. 실제 결제는 연동하지 않고 가입 시 지급하는 크레딧(500,000)으로 처리합니다.

이 프로젝트의 목적은 서비스 자체보다 **DevOps 파이프라인 구축과 협업 과정**, 그리고 아래 두 가지 기술 과제를 직접 설계하고 검증하는 데 있습니다.

| 과제 | 해결 방법 |
| --- | --- |
| 동시 입찰 순서 판정 | 상품 행 비관적 락(`SELECT ... FOR UPDATE`)으로 같은 상품의 입찰을 한 줄로 처리. 동시에 와도 최고가는 1건만 확정 |
| 마감 직전 입찰(안티 스나이핑) | 마감 30초 안에 유효 입찰이 오면 마감 시각을 1분 연장 (상품당 1회) |

## 목차

- [주요 기능](#주요-기능)
- [아키텍처](#아키텍처)
- [기술 스택](#기술-스택)
- [저장소 구조](#저장소-구조)
- [로컬 실행](#로컬-실행)
- [CI/CD와 배포](#cicd와-배포)
- [관측과 장애 대응](#관측과-장애-대응)
- [데이터 모델](#데이터-모델)
- [실시간 이벤트](#실시간-이벤트)
- [테스트](#테스트)
- [팀과 협업 방식](#팀과-협업-방식)

## 주요 기능

| 구분 | 기능 |
| --- | --- |
| 계정 | 회원가입(크레딧 500,000 지급), 로그인(JWT), 마이페이지 |
| 경매 | 상품 등록과 이미지 업로드, 진행 중 · 종료 탭, 판매자 경매 취소(유효 입찰이 없을 때) |
| 입찰 | 최고가 판정, 동시 입찰 처리, 같은 사용자 10초 쿨다운, 판매자 본인 입찰 차단, 입찰 취소(직전 유효 입찰로 현재가 복원) |
| 크레딧 | 최고 입찰자인 진행 중 경매의 금액만큼 크레딧 묶음, 사용 가능 크레딧 초과 입찰 차단, 낙찰 시 판매자에게 대금 지급 |
| 마감 | 5초 주기 스케줄러가 마감 처리, 낙찰 · 유찰 확정, 낙찰자 · 판매자 · 참여자 팝업 알림 |
| 실시간 | 현재가 · 마감 연장 · 낙찰 · 취소를 WebSocket으로 모든 참여자 화면에 반영 |

## 아키텍처

```mermaid
flowchart LR
    B[브라우저] --> I[Ingress]
    I --> F[Frontend<br/>nginx + React]
    F -- /api --> E[경매 엔진<br/>Spring Boot]
    F -- /ws --> R[실시간 중계<br/>Node.js]
    E --> DB[(PostgreSQL)]
    E --> S3[(SeaweedFS<br/>상품 이미지)]
    E -- 커밋 후 이벤트 발행 --> RD[(Redis Pub/Sub)]
    RD --> R
    R -- WebSocket --> B
```

- 경매 엔진은 DB 커밋이 끝난 뒤 Redis 채널 `auction_events`로 이벤트를 발행하고, 실시간 중계 엔진이 이를 구독해 WebSocket으로 전달합니다. 두 서비스는 서로의 주소를 모릅니다.
- 운영 환경은 학교 서버 1대의 k3s(단일 노드)입니다. 경매 엔진 · 실시간 중계 · 프론트엔드는 각각 Pod 2개, PostgreSQL · Redis · SeaweedFS는 각각 1개로 운영합니다.

## 기술 스택

| 파트 | 스택 |
| --- | --- |
| **경매 엔진** | Java 21, Spring Boot 4.1, Spring Data JPA, PostgreSQL 16, Flyway, Redis 7, JWT, ShedLock, AWS SDK(S3) |
| **실시간 중계** | Node.js, ws, ioredis, pino |
| **Frontend** | React, TypeScript, Vite, React Router, nginx |
| **인프라** | Docker, Docker Compose, Kubernetes(k3s), Kustomize, SeaweedFS |
| **CI/CD** | GitHub Actions, GHCR, Playwright, Checkstyle, ESLint, markdownlint |
| **관측 · 알람** | Prometheus, Alertmanager, Grafana, Loki, Grafana Alloy, Tempo, OpenTelemetry, node-exporter, kube-state-metrics, cAdvisor |
| **AI 운영 도구** | Python, Claude API (트리아지 봇, 로그 상관관계 분석, Playwright 실패 원인 분석, AI 모니터) |

## 저장소 구조

| 경로 | 내용 |
| --- | --- |
| [`auction-engine/`](auction-engine/) | 경매 엔진. API 명세는 [`auction-engine/docs/`](auction-engine/docs/) |
| [`realtime-relay/`](realtime-relay/README.md) | 실시간 중계 엔진, 이벤트 계약, 부하 테스트 스크립트([`load-test/`](realtime-relay/load-test/README.md)) |
| [`frontend/`](frontend/README.md) | React 화면, nginx 설정, Playwright E2E 테스트 |
| [`k8s/`](k8s/README.md) | k3s 배포 매니페스트(서비스, 모니터링 스택), 서버 초기 설정 절차 |
| [`monitoring/`](monitoring/README.md) | Prometheus 설정, [트리아지 봇](monitoring/triage-bot/README.md), [AI 모니터](monitoring/ai-monitor/README.md) |
| [`logging/`](logging/README.md) | Loki · Alloy · Tempo 설정, [로그 상관관계 분석 도구](logging/ai-log-analyzer/README.md) |
| [`docs/runbooks/`](docs/runbooks/README.md) | critical 알람별 장애 대응 절차 |
| [`scripts/`](scripts/) | Playwright 실패 원인 분석, 배포 실패 분석 스크립트 |
| [`.github/workflows/`](.github/workflows/) | Lint, CI, Playwright E2E, 배포 워크플로 |

## 로컬 실행

Docker와 Docker Compose가 필요합니다.

```bash
# 서비스 전체 (DB, Redis, 경매 엔진, 실시간 중계, 프론트엔드)
docker compose up -d --build

# 로그 · 트레이스(Loki, Tempo, Grafana)와 지표 · 알람(Prometheus, Alertmanager)까지 함께
docker compose -f docker-compose.yml -f docker-compose.logging.yml -f docker-compose.monitoring.yml up -d --build
```

| 서비스 | 주소 |
| --- | --- |
| 프론트엔드 | <http://localhost:3000> |
| 경매 엔진 API | <http://localhost:8080> |
| 실시간 중계(WebSocket) | `ws://localhost:4000` |
| Grafana (로깅 스택 포함 시) | <http://localhost:3001> |
| Prometheus (모니터링 스택 포함 시) | <http://localhost:9090> |

경매 엔진만 직접 띄울 때는 `docker compose up -d db redis`로 의존 서비스를 먼저 실행한 뒤 `auction-engine/`에서 `./gradlew bootRun`을 실행합니다.

## CI/CD와 배포

**CI** (`baseline` 대상 PR마다 실행)

- 서비스별 Lint: Checkstyle(경매 엔진), ESLint(실시간 중계 · 프론트엔드), markdownlint, 알람 규칙 · Runbook 검사
- 테스트: 경매 엔진 `./gradlew test`, Playwright E2E, Python 도구 단위 테스트
- 이미지 빌드 검증, Kubernetes 매니페스트 검증(kustomize, kubeconform)

**CD** (`baseline`에 머지되면 [`deploy-baseline.yml`](.github/workflows/deploy-baseline.yml) 실행)

1. 서비스 이미지를 빌드해 GHCR에 커밋 SHA 태그로 push
2. 학교 서버의 self-hosted runner가 k3s에 롤링 배포
3. 배포 후 스모크 테스트
4. 실패하면 배포 직전 이미지로 자동 롤백, 트리아지 봇이 실패 원인을 분석해 Discord에 게시

배포 환경은 로컬 Docker Compose → AWS EC2 → 학교 서버(Docker Compose) → k3s 순서로 옮겨 왔습니다. 서버 초기 설정과 Secret 생성 절차는 [`k8s/README.md`](k8s/README.md)에 있습니다.

## 관측과 장애 대응

| 영역 | 구성 |
| --- | --- |
| 지표 | Prometheus가 각 서비스와 서버 · 쿠버네티스 상태를 수집. 경매 엔진은 입찰 성공 · 거절 사유 · 마감 연장 · 낙찰/유찰 지표를 노출 |
| 로그 | 모든 서비스가 JSON 로그를 출력하고 Alloy가 Loki로 수집 |
| 트레이스 | 경매 엔진은 OpenTelemetry로 입찰 요청의 처리 구간(HTTP → DB → Redis 발행)을 Tempo에 기록 |
| 대시보드 | Grafana 대시보드를 저장소의 JSON으로 관리 ([`k8s/monitoring/config/dashboards/`](k8s/monitoring/config/dashboards/)) |
| 알람 | Alertmanager → Discord. critical 알람에는 [Runbook](docs/runbooks/README.md) 링크가 붙음 |
| 트리아지 봇 | critical 알람이나 배포 실패가 발생하면 읽기 전용 도구로 상태 · 로그 · 지표 · 트레이스를 조회하고, Claude가 Runbook 기준으로 원인과 권장 조치를 정리해 Discord에 게시. 조치는 사람이 결정 |

## 데이터 모델

DB 스키마는 Flyway 마이그레이션([`db/migration/`](auction-engine/src/main/resources/db/migration/))으로 관리합니다.

### 상품 (`products`)

| 필드 | 설명 |
| --- | --- |
| `id` | UUID |
| `title`, `description`, `image_url` | 상품 정보 |
| `starting_price`, `current_price`, `bid_unit` | 시작가, 현재 최고가, 최소 입찰 단위 |
| `seller_id`, `winner_id` | 판매자, 낙찰자 |
| `status` | `PENDING`(등록대기) · `IN_PROGRESS`(진행중) · `EXTENDED`(마감연장) · `SOLD`(낙찰) · `UNSOLD`(유찰) · `COMPLETED`(완료) · `CANCELLED`(경매 취소) |
| `start_at`, `end_at`, `extension_count` | 시작 · 마감 시각(연장 시 갱신), 연장 횟수 |

### 입찰 (`bids`)

입찰마다 새 행을 추가하는 로그 테이블입니다. 진 입찰과 취소된 입찰도 지우지 않고 남겨 동시성 처리를 확인하는 근거로 씁니다.

| 필드 | 설명 |
| --- | --- |
| `id`, `product_id`, `bidder_id` | 입찰 ID, 대상 상품, 입찰자 |
| `amount`, `bid_at` | 입찰 금액, 입찰 시각 |
| `is_valid` | 최고가 갱신 성공 여부 |
| `cancelled_at`, `cancel_reason` | 입찰 취소 시각과 사유 |

### 사용자 (`users`)

| 필드 | 설명 |
| --- | --- |
| `id`, `username`, `email`, `password_hash` | 계정 정보 |
| `credit` | 보유 크레딧 (가입 시 500,000) |

**크레딧 정책**: 입찰하면 내가 최고 입찰자인 진행 중 경매의 현재가만큼 크레딧이 묶입니다. 사용 가능 크레딧은 보유 크레딧에서 묶인 금액을 뺀 값이고, 이를 넘는 입찰은 거절됩니다. 다른 사람이 더 높게 입찰하면 묶임이 풀리고, 낙찰되면 차감되어 판매자에게 지급됩니다.

## 실시간 이벤트

경매 엔진이 Redis 채널 `auction_events` 하나로 발행하고, 실시간 중계 엔진이 그대로 브라우저에 전달합니다. 이벤트 종류는 payload의 `event` 필드로 구분합니다. 필드별 형식은 [`realtime-relay/README.md`](realtime-relay/README.md)에 있습니다.

| 이벤트 | 발생 시점 |
| --- | --- |
| `bid_placed` | 입찰로 최고가가 갱신됐을 때 |
| `auction_extended` | 안티 스나이핑으로 마감이 연장됐을 때 |
| `auction_closed` | 마감 처리(낙찰 또는 유찰)됐을 때 |
| `bid_cancelled` | 입찰이 취소됐을 때 |
| `auction_cancelled` | 판매자가 경매를 취소했을 때 |

## 테스트

| 종류 | 내용 | 위치 |
| --- | --- | --- |
| 단위 · 통합 | 경매 엔진 JUnit (동시 입찰 시 최고가 1건 확정 포함) | [`auction-engine/src/test/`](auction-engine/src/test/) |
| E2E | Playwright로 상품 목록 · 상세 · 입찰 · 실시간 갱신 · 마감 시나리오 | [`frontend/tests/`](frontend/tests/) |
| 부하 | k6로 입찰자와 WebSocket 관전자 부하 | [`realtime-relay/load-test/`](realtime-relay/load-test/README.md) |

최종 발표에서 운영 서버를 대상으로 세 가지를 검증했습니다.

| 테스트 | 시나리오 | 결과 | 발견한 문제와 개선 |
| --- | --- | --- | --- |
| 부하 | 입찰자 100명(10초마다 입찰) + 관전자 300명, 5분 30초 | 입찰 2,752건 5xx 0건, 응답 p95 46ms · p99 106ms, 실시간 이벤트 257,024건 유실 0 | 측정 중 대시보드만 바꾼 PR 머지로 전체 재배포 → 502 9건, WebSocket 303개 동시 끊김. 향후 CI 경로 필터, WebSocket을 relay로 직접 연결 |
| Redis 장애 | 입찰 중 Redis 중단 후 약 4분 뒤 복구 | 입찰은 DB에 반영(5xx 0), 응답 p95 46ms → 1.12초, 실시간 이벤트 0건 | 에러 없이 느려지는 조용한 장애를 알릴 알람이 없었음 → critical 알람 2종과 Runbook 추가. 재측정 시 약 1분 뒤 알람, 21초 뒤 트리아지 봇 원인 분석 |
| 동시 입찰 정합성 | 상품 1개에 N명이 같은 금액으로 동시 입찰, 50명 → 10,000명 | 10,000명에서도 최고가 1건만 확정. 교내망 5,000명까지 처리율 100%, 6,000명 76%, 10,000명 62% | 6,000명 이상에서 DB 커넥션 대기 → 상태 검사 실패 → 엔진 재시작 → 502. 같은 상품 입찰을 순차 처리하는 구조라 처리량 자체는 구조 변경이 필요 |

## 팀과 협업 방식

| 이름 | 역할 |
| --- | --- |
| 오승민 (팀장) | 경매 엔진 |
| 김수연 | 실시간 중계 엔진, 로깅 |
| 최은오 | Frontend, E2E 테스트 |
| 이승철 | DevOps, 인프라, 장애 대응 |

- `baseline` 브랜치를 기준으로 기능별 브랜치를 만들고 PR로 머지합니다. `main`에는 직접 커밋하지 않습니다.
- PR은 1명 이상 리뷰 승인과 CI 통과 후 머지합니다.
- 커밋 메시지는 `feat` · `fix` · `docs` · `refactor` · `test` · `chore` 접두어를 씁니다.
- 이슈 제목은 `[경매엔진]` · `[중계엔진]` · `[프론트엔드]` · `[DevOps]`로 파트를 표시합니다.
- 주 1회 정기 회의를 하고 회의록과 설계 문서는 Notion에 남깁니다.
