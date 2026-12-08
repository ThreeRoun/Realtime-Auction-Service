# Kubernetes 배포 구성

경매 서비스(경매 엔진 / 실시간 중계 / Frontend / Redis / Postgres)와 모니터링·로깅·알람 스택을 배포하는 Kubernetes 매니페스트.
(이전의 서버용 compose 배포는 k3s 전환 후 제거했다. 로컬 개발은 루트의 `docker-compose.yml`을 쓴다)
단일 노드 k3s(학교 서버)를 기준으로 작성했다.

## 구조

```text
k8s/
├── base/                    # 환경 공통 리소스 (namespace: auction)
│   ├── namespace.yaml
│   ├── configmap.yaml       # 비밀이 아닌 환경변수
│   ├── postgres.yaml        # StatefulSet + PVC(5Gi), Service: auction-db
│   ├── redis.yaml           # Deployment, Service: auction-redis
│   ├── object-storage.yaml  # 상품 이미지 저장소(SeaweedFS, S3 호환) StatefulSet + PVC(2Gi), Service: auction-s3
│   ├── auction-engine.yaml  # Deployment(replica 2)
│   ├── realtime-relay.yaml  # Deployment(replica 2)
│   ├── frontend.yaml        # Deployment(replica 2)
│   ├── ingress.yaml         # 외부 진입점 → frontend(nginx)
│   └── kustomization.yaml
├── overlays/prod/           # 이미지 태그 지정
├── migrations/              # 일회성 작업 (kustomization에 포함되지 않음, 직접 실행)
└── monitoring/              # 모니터링·로깅·알람 스택 (namespace: monitoring) - 앱과 따로 적용
    ├── prometheus.yaml      # 지표 수집 + 알람 규칙 평가 (PVC 5Gi, 7일 보존)
    ├── alertmanager.yaml    # 알람 → Discord 발송
    ├── node-exporter.yaml   # 서버 CPU/메모리/디스크 지표 (DaemonSet)
    ├── kube-state-metrics.yaml # Pod 재시작/Pending 등 k8s 상태 지표
    ├── loki.yaml            # 로그 저장 (PVC 5Gi, 7일 보존)
    ├── tempo.yaml           # 트레이스 저장 (PVC 5Gi, 7일 보존)
    ├── alloy.yaml           # Pod 로그 수집 → Loki, 앱 트레이스(OTLP) 수신 → Tempo
    ├── grafana.yaml         # 조회 UI (PVC 1Gi) + Ingress /grafana
    ├── triage-bot.yaml      # 장애 트리아지 봇 (critical 알람 → Discord, monitoring/triage-bot)
    ├── config/              # 각 도구 설정 파일 (configMapGenerator로 ConfigMap 생성)
    │   ├── rules/           # 알람 규칙 + 단위 테스트 (compose와 공용)
    │   ├── dashboards/      # Grafana 대시보드 JSON (자동 등록)
    │   └── alertmanager.yml # 알림 라우팅 (compose와 공용)
    └── kustomization.yaml
```

Service 이름을 compose의 컨테이너 이름(`auction-db`, `auction-redis`, `auction-engine`, `realtime-relay`)과 같게 맞춰서,
`frontend/nginx.conf`와 각 서비스의 환경변수를 수정하지 않고 그대로 쓴다.

트래픽 흐름: `Ingress(:80)` → `frontend(nginx)` → `/api`, `/images`는 `auction-engine`, `/ws`는 `realtime-relay`
(`/grafana`만 모니터링 스택의 Grafana로 간다)

## 사전 준비 (최초 1회)

### 1. k3s 설치

```bash
curl -sfL https://get.k3s.io | sh -
sudo kubectl get nodes
```

k3s에는 Traefik(Ingress Controller)과 local-path(기본 StorageClass)가 포함되어 있어 별도 설치가 필요 없다.

`/etc/rancher/k3s/k3s.yaml`은 root만 읽을 수 있으므로, kubectl을 쓸 계정(본인, self-hosted runner 계정)마다 복사해 둔다.
클러스터 관리자 권한이 담긴 파일이라 `--write-kubeconfig-mode 644`로 모두에게 여는 방식은 쓰지 않는다.

```bash
mkdir -p ~/.kube
sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
sudo chown "$(id -u):$(id -g)" ~/.kube/config
chmod 600 ~/.kube/config
kubectl get nodes
```

### 2. 네임스페이스와 Secret 생성

Secret은 저장소에 커밋하지 않고 서버에서 직접 만든다.

```bash
kubectl create namespace auction

# DB 계정, JWT 서명 키, 상품 이미지 저장소(auction-s3) 접속 키
kubectl -n auction create secret generic auction-secret \
  --from-literal=POSTGRES_USER=auction \
  --from-literal=POSTGRES_PASSWORD='<DB 비밀번호>' \
  --from-literal=JWT_SECRET="$(openssl rand -base64 32)" \
  --from-literal=S3_ACCESS_KEY="$(openssl rand -hex 10)" \
  --from-literal=S3_SECRET_KEY="$(openssl rand -hex 20)"

# GHCR private 이미지 pull용 (read:packages 권한이 있는 PAT)
kubectl -n auction create secret docker-registry ghcr-secret \
  --docker-server=ghcr.io \
  --docker-username='<GitHub 사용자명>' \
  --docker-password='<PAT>'
```

> `POSTGRES_PASSWORD`는 DB를 처음 초기화할 때만 적용된다. 이미 데이터가 있는 PVC에서는 Secret만 바꿔도 비밀번호가 바뀌지 않는다.
>
> `S3_ACCESS_KEY`/`S3_SECRET_KEY`는 경매 엔진과 `auction-s3`가 같이 쓴다. `auction-s3`가 이 값을 JSON 설정 파일에 그대로 넣으므로 위처럼 hex 문자열만 쓴다.
> 키를 바꾸면 두 쪽 모두 재시작해야 반영된다 (`kubectl -n auction rollout restart statefulset/auction-s3 deploy/auction-engine`).

### 3. 모니터링 스택용 네임스페이스와 Secret 생성

Grafana 관리자 계정도 저장소에 커밋하지 않고 서버에서 직접 만든다. 이 Secret이 없으면 CI의 모니터링 배포 job이 실패한다.

```bash
kubectl create namespace monitoring

kubectl -n monitoring create secret generic grafana-admin \
  --from-literal=admin-user=admin \
  --from-literal=admin-password="$(openssl rand -base64 18)"

# 생성된 비밀번호 확인
kubectl -n monitoring get secret grafana-admin -o jsonpath='{.data.admin-password}' | base64 -d; echo
```

> Grafana는 처음 기동할 때만 이 값으로 관리자 계정을 만든다. 이후 비밀번호를 바꾸려면 Grafana UI에서 바꾸거나
> `kubectl -n monitoring exec deploy/grafana -- grafana cli admin reset-admin-password '<새 비밀번호>'`를 쓴다.

알람을 받을 Discord 채널의 webhook URL도 Secret으로 만든다
(Discord 채널 설정 → 연동 → 웹후크 → 새 웹후크 → URL 복사).
이 Secret이 없어도 Alertmanager는 뜨지만 알림이 발송되지 않는다 (CI에 경고 표시).

```bash
kubectl -n monitoring create secret generic alertmanager-discord \
  --from-literal=discord-webhook-url='https://discord.com/api/webhooks/...'
```

> URL을 바꾼 뒤에는 `kubectl -n monitoring rollout restart deploy/alertmanager`로 반영한다.

트리아지 봇의 Claude 분석에 쓸 Anthropic API 키도 Secret으로 만든다 (선택).
이 Secret이 없으면 봇은 분석 없이 알람 요약, Runbook 링크, 상태 조회 결과만 게시한다.
자세한 내용은 [monitoring/triage-bot/README.md](../monitoring/triage-bot/README.md#서버-설정)를 본다.

```bash
read -rs ANTHROPIC_KEY && kubectl -n monitoring create secret generic triage-bot-anthropic \
  --from-literal=api-key="$ANTHROPIC_KEY"; unset ANTHROPIC_KEY
```

## 배포

### 자동 배포 (CI)

`baseline` 브랜치에 머지되면 `.github/workflows/deploy-baseline.yml`이 다음 순서로 배포한다.

1. 3개 서비스 이미지를 빌드해 GHCR에 `<커밋 SHA>`, `baseline-latest` 태그로 push
2. 서버의 self-hosted runner가 배포 직전 이미지를 기록한 뒤, 이미지 태그를 커밋 SHA로 바꿔 `kubectl apply`
3. `rollout status`로 3개 Deployment 롤아웃 완료 대기 (최대 5분)
4. `http://localhost/`, `http://localhost/api/products` 스모크 테스트 (Ingress 경유)
5. 2~4 중 하나라도 실패하면 **배포 직전 이미지로 자동 롤백**

롤링 업데이트가 `maxUnavailable: 0`이라 새 Pod가 준비되지 않으면 기존 Pod가 계속 요청을 받는다.
실행 결과와 배포된 이미지는 Actions 실행 화면의 Summary에서 확인할 수 있다.

앱 배포가 끝나면 별도 job(`deploy-monitoring`)이 모니터링 스택(`k8s/monitoring`)을 적용한다.

- 앱 배포와 분리돼 있어 모니터링 쪽이 실패해도 **앱은 롤백되지 않는다**.
- 앱 배포가 실패해도 모니터링 스택은 적용한다 (장애 상황 확인용).
- 스모크 테스트: `/grafana/api/health` 응답 확인. Prometheus가 경매 엔진 지표를 못 가져오면 경고만 남긴다.

### 수동 배포

```bash
kubectl apply -k k8s/overlays/prod
kubectl -n auction get pods
```

특정 커밋 버전으로 배포하려면 prod overlay를 감싸는 임시 overlay로 이미지 태그만 바꿔서 적용한다 (CI와 같은 방식, `kustomize` 바이너리 불필요).

```bash
SHA=<커밋 SHA>
mkdir -p .deploy && cat > .deploy/kustomization.yaml <<EOF
resources:
  - ../k8s/overlays/prod
images:
  - name: ghcr.io/threeroun/auction-engine
    newTag: "$SHA"
  - name: ghcr.io/threeroun/realtime-relay
    newTag: "$SHA"
  - name: ghcr.io/threeroun/frontend
    newTag: "$SHA"
EOF
kubectl apply -k .deploy && rm -r .deploy
```

## 모니터링·로깅 (k8s/monitoring)

```text
auction-engine     ─┐
node-exporter      ─┤
kube-state-metrics ─┼─(지표)─▶ Prometheus ─(알람 규칙)─▶ Alertmanager ─▶ Discord
kubelet(cAdvisor)  ─┘              │
모든 Pod ─(로그, Kubernetes API)─▶ Alloy ─▶ Loki ─┤
엔진, relay ─(트레이스, OTLP)───▶ Alloy ─▶ Tempo ─┴─▶ Grafana (/grafana)
```

| 구성 요소 | 역할 | 비고 |
| --- | --- | --- |
| Prometheus | `auction`, `monitoring` 네임스페이스에서 `prometheus.io/scrape: "true"` annotation이 붙은 Pod 지표 수집, 알람 규칙 평가 | 7일 또는 4GB 보존 |
| Alertmanager | 알람 그룹핑/억제 후 Discord 발송 | webhook URL은 `alertmanager-discord` Secret |
| node-exporter | 서버 CPU/메모리/디스크 지표 | DaemonSet, hostNetwork 미사용(포트 외부 비노출) |
| kube-state-metrics | Pod 재시작, Pending, replica 준비 상태 등 k8s 객체 상태 지표 | 읽기 전용 ClusterRole |
| cAdvisor | 컨테이너별 실제 CPU/메모리/네트워크 사용량 | 별도 Pod 없이 kubelet 내장 엔드포인트 수집, 권한은 `nodes/metrics` 읽기만 |
| Alloy | 모든 네임스페이스의 Pod 로그를 Kubernetes API(`pods/log`)로 읽어 Loki로 전송, 앱 트레이스(OTLP)를 받아 Tempo로 전송 | 노드 디스크 마운트 없음, replica 1, Service `alloy`(4317 gRPC / 4318 HTTP) |
| Loki | 로그 저장 | 7일 보존 |
| Tempo | 트레이스 저장 (2.10.x 단일 바이너리) | 7일 보존, PVC 5Gi |
| Grafana | 지표·로그·트레이스·알람 조회, 데이터 소스(Prometheus, Loki, Tempo, Alertmanager)와 대시보드 자동 등록 | `http://<서버>/grafana` |
| triage-bot | critical 알람을 받아 트리아지 결과를 Discord에 게시 ([monitoring/triage-bot](../monitoring/triage-bot/README.md)) | 기존 Discord 알람과 별도 경로, Claude 분석 결과(API 키는 `triage-bot-anthropic` Secret) + 상태 조회 + Runbook 링크 |

수동 적용:

```bash
kubectl apply -k k8s/monitoring
kubectl -n monitoring get pods
```

**지표 수집 대상 추가**: Pod 템플릿에 annotation만 붙이면 Prometheus가 자동으로 찾는다 (`k8s/base/auction-engine.yaml` 참고).

```yaml
annotations:
  prometheus.io/scrape: "true"
  prometheus.io/port: "8080"
  prometheus.io/path: /actuator/prometheus
```

**라벨**: compose 환경과 같은 이름을 쓰므로 `monitoring/README.md`, `logging/README.md`의 PromQL/LogQL 예시를 그대로 쓸 수 있다.

- 지표: `job`(= Pod의 `app` 라벨, 예: `auction-engine`), `namespace`, `pod`
- 로그: `service`(= Pod의 `app` 라벨, 없으면 `app.kubernetes.io/name` / `k8s-app`), `namespace`, `pod`, `container`

**트레이스 (이슈 #159)**: 엔진과 relay는 `k8s/base/configmap.yaml`의 OpenTelemetry 표준 환경변수
(`OTEL_EXPORTER_OTLP_ENDPOINT=http://alloy.monitoring.svc.cluster.local:4318`, `OTEL_SERVICE_NAME` 등)로 Alloy에 트레이스를 보낸다.
계측(엔진의 OTel Java 에이전트, relay의 OTel Node SDK)이 들어가기 전에는 이 값들이 아무 영향을 주지 않는다.
`OTEL_SERVICE_NAME`은 Pod의 `app` 라벨(= Loki `service` 라벨)과 같아야 Grafana에서 트레이스 → 로그 이동이 동작한다.
Grafana에서는 Explore → Tempo로 트레이스를 찾고, span의 LOG 버튼으로 같은 `trace_id`의 로그를,
Loki 로그 줄의 `trace_id` 링크로 트레이스를 연다. 수집 경로만 확인할 때는 Alloy로 테스트 트레이스를 보낸다:

```bash
kubectl -n monitoring port-forward svc/alloy 4318:4318 &
python3 logging/tempo/send_test_trace.py   # 출력된 trace_id를 Grafana Explore → Tempo에서 검색
```

**설정 변경**: `k8s/monitoring/config/`의 파일을 고치면 ConfigMap 이름(해시)이 바뀌어 해당 Pod가 자동으로 재시작된다.
알람 규칙(`config/rules/`)과 `config/alertmanager.yml`은 로컬 compose도 같은 파일을 마운트해서 쓴다.
수집 설정(`prometheus.yml`, `config.alloy`)은 환경마다 수집 방식이 달라 compose용(`monitoring/`, `logging/`)과 별개다.

### 대시보드

`config/dashboards/*.json`이 Grafana의 **Dashboards → Realtime Auction** 폴더에 자동 등록된다.
패널의 기준선(빨간 선)은 알람 기준과 같게 맞춰 두었다.

| 대시보드 | 내용 |
| --- | --- |
| `auction-engine` | 인스턴스 수, 요청 수, 5xx 비율, 경매 지표(입찰 성공·거절 사유, 마감 연장, 낙찰·유찰, 이벤트 발행 실패), 입찰 응답 시간(p50/95/99), HikariCP 커넥션, JVM 힙/GC/스레드, 에러·경고 로그(Loki) |
| `클러스터 · 서버` | CrashLoopBackOff/Pending/준비 안 된 replica, Pod 목록(상태·재시작), 컨테이너 대기·종료 사유, requests/limits, 컨테이너별 실제 CPU/메모리(limit 대비)/네트워크 사용량, 서버 CPU/메모리/디스크 |

**수정 방법**: 레포의 JSON이 원본이라 Grafana UI에서는 저장할 수 없다 (`allowUiUpdates: false`, 배포 때마다 덮어쓰기 때문).

1. Grafana에서 대시보드를 편집한다 (저장 대신 아래로)
2. **Export → Export as JSON**에서 "Export the dashboard to use in another instance"는 **끄고** 복사한다
3. `config/dashboards/<이름>.json`에 덮어쓰고 커밋한다. 새 대시보드라면 `kustomization.yaml`의 `grafana-dashboards`에도 파일을 추가한다

> 데이터 소스는 대시보드 변수(`$datasource`, `$logs`)로 고르게 되어 있다. 새 패널도 데이터 소스를 `${datasource}`로 둬야
> 다른 환경에서 데이터 소스 uid가 달라도 동작한다.
>
> cAdvisor 지표는 디스크 사용량을 줄이려고 대시보드에 쓰는 4개(CPU, 메모리 working set, 네트워크 송수신)만 남긴다
> (`config/prometheus.yml`의 `kubelet-cadvisor` job). 다른 지표가 필요하면 그 job의 `metric_relabel_configs`에 추가한다.

### 알람

규칙 파일은 `config/rules/`에 있고, 수정 후 PR 전에 단위 테스트를 돌린다 (CI `Lint / monitoring`에서도 실행).

**Runbook**: critical 알람은 대응 절차를 [docs/runbooks/](../docs/runbooks/README.md)에 알람 이름과 같은 파일로 둔다.
규칙의 `runbook_url` annotation으로 Discord 알림에 링크가 붙는다. critical 알람을 추가하면 Runbook도 함께 작성한다
(없으면 CI `Lint / monitoring`의 Runbook 검사가 실패한다).

```bash
docker run --rm -v "$PWD/k8s/monitoring/config/rules":/r -w /r --entrypoint sh prom/prometheus:v3.0.1 \
  -c 'promtool check rules *.rules.yml && cd tests && promtool test rules *.test.yml'
```

| 파일 | 알람 | 심각도 | 조건 |
| --- | --- | --- | --- |
| `auction-engine.rules.yml` | 엔진 다운, 5xx, 입찰 실패, DB 커넥션, 지연, JVM | | 목록은 [monitoring/README.md](../monitoring/README.md#알람-alerting) |
| `node.rules.yml` | `NodeDiskSpaceLow` | warning | 디스크 여유 < 15% (5분) |
| | `NodeDiskSpaceCritical` | critical | 디스크 여유 < 5% (2분) - DB 쓰기 실패 직전 |
| | `NodeDiskWillFillIn24h` | warning | 최근 6시간 추세로 24시간 내 가득 참 (여유 < 40%일 때) |
| | `NodeMemoryLow` | warning | 사용 가능 메모리 < 10% (5분) |
| | `NodeCpuHigh` | warning | CPU 사용률 > 90% (15분) |
| `kubernetes.rules.yml` | `KubePodCrashLooping` | warning | CrashLoopBackOff 10분 지속 (기동 중 일시적 재시작 제외) |
| | `KubeContainerOOMKilled` | warning | 메모리 limit 초과로 재시작 |
| | `KubePodNotRunning` | warning | Pending/Failed/Unknown 10분 지속 |
| | `KubeDeploymentReplicasUnavailable` | warning | 준비 안 된 replica 10분 지속 |
| | `KubeStatefulSetReplicasUnavailable` | critical | DB(StatefulSet) Ready 아님 5분 |
| `monitoring.rules.yml` | `MonitoringTargetDown` | warning | 엔진 외 수집 대상(node-exporter 등) 5분 응답 없음 |
| | `AlertmanagerNotificationsFailing` | warning | Discord 발송 실패 10분 지속 (UI/Grafana에서 확인) |

- Kubernetes 알람은 `auction`, `monitoring` 네임스페이스만 대상이다.
- 같은 `service` 라벨(`auction-engine` / `node` / `kubernetes` / `monitoring`)에 critical이 떠 있으면 warning은 억제된다.
- 테스트 알람 발송: `kubectl -n monitoring port-forward svc/alertmanager 9093` 후
  [monitoring/README.md](../monitoring/README.md)의 "Discord 알림 연결" 4번 `curl` 명령을 그대로 쓴다.

## 자주 쓰는 명령

```bash
# 배포 진행 상황 / 롤백
kubectl -n auction rollout status deploy/auction-engine
kubectl -n auction rollout undo deploy/auction-engine

# 로그
kubectl -n auction logs -f deploy/auction-engine
kubectl -n auction logs -l app=realtime-relay --prefix

# Secret 변경 후 반영 (Secret은 바뀌어도 Pod가 자동 재시작되지 않음)
kubectl -n auction rollout restart deploy/auction-engine
```

## 현재 제약

- **auction-engine은 replica 1개로 고정**: 상품 이미지를 로컬 디스크(ReadWriteOnce PVC)에 저장하고, `@Scheduled` 작업이 모든 Pod에서 실행되기 때문.
- **realtime-relay 헬스체크는 TCP 포트 확인 수준**: HTTP 헬스 엔드포인트가 필요하다(#103). auction-engine은 Actuator probe(`/actuator/health/liveness`, `/actuator/health/readiness`)를 쓴다.
- **모니터링 스택은 단일 replica**: Prometheus/Loki/Grafana는 PVC(ReadWriteOnce)를 쓰고 `Recreate` 전략이라
  설정 변경으로 재시작되는 동안(수십 초) 조회와 수집이 잠깐 끊긴다.
- **realtime-relay는 지표 미노출**: relay 자체 지표(연결 수 등)는 없고, Pod 상태(재시작/Pending)만 kube-state-metrics로 본다.
- **서버 네트워크 지표 없음**: node-exporter가 hostNetwork를 쓰지 않아(포트 외부 비노출) 네트워크 지표는 서버 NIC 기준이 아니다.
- **compose 배포와 동시 운영 금지**: 같은 서버에서 compose와 k3s를 함께 띄우면 DB가 두 벌이 된다. 전환 시 기존 compose DB를 `pg_dump`로 옮긴 뒤 compose를 내린다.

## 상품 이미지 저장소 이전 (이슈 #101)

경매 엔진이 상품 이미지를 Pod 로컬 PVC(`product-images`)에 저장하던 구조에서, 공유 오브젝트 스토리지(`auction-s3`)에 저장하는 구조로 바꾸면서 한 번만 하는 작업이다.
오브젝트 키가 파일명 그대로라서 DB의 `imageUrl`은 고치지 않는다.

`kubectl apply -k`는 base에서 빠진 리소스를 지우지 않으므로, 기존 `product-images` PVC는 직접 지우기 전까지 남아 있다.

### 1. 머지 전: Secret에 접속 키 추가

`auction-secret`에 `S3_ACCESS_KEY`/`S3_SECRET_KEY`가 없으면 경매 엔진과 `auction-s3` Pod가 뜨지 않는다 (CI 배포도 이 단계에서 실패한다).

```bash
kubectl -n auction patch secret auction-secret --type merge -p "{\"stringData\":{
  \"S3_ACCESS_KEY\":\"$(openssl rand -hex 10)\",
  \"S3_SECRET_KEY\":\"$(openssl rand -hex 20)\"}}"
```

### 2. 머지 전: 저장소를 먼저 띄우고 기존 이미지 복사

머지 직후부터 엔진이 새 저장소에서 이미지를 읽으므로, 그 전에 미리 복사해 두면 기존 이미지가 안 보이는 시간이 없다.

```bash
kubectl apply -n auction -f k8s/base/object-storage.yaml
kubectl -n auction rollout status statefulset/auction-s3 --timeout=300s

kubectl apply -f k8s/migrations/product-images-to-s3.yaml
kubectl -n auction wait --for=condition=complete job/product-images-to-s3 --timeout=300s
kubectl -n auction logs job/product-images-to-s3 | tail -3   # 원본 파일 수와 버킷 오브젝트 수가 같은지 확인
```

### 3. 머지 → CI 배포

경매 엔진이 `s3` 모드, replica 2로 바뀐다.

### 4. 머지 후: 한 번 더 복사

2번 이후 머지 전까지 업로드된 이미지는 아직 옛 PVC에만 있다. 같은 Job을 다시 돌리면 새로 생긴 파일만 복사한다.

```bash
kubectl -n auction delete job product-images-to-s3
kubectl apply -f k8s/migrations/product-images-to-s3.yaml
kubectl -n auction wait --for=condition=complete job/product-images-to-s3 --timeout=300s
kubectl -n auction logs job/product-images-to-s3 | tail -3
```

### 5. 확인

```bash
# 이미지가 있는 상품의 imageUrl을 골라 여러 번 조회해서 (두 Pod에 나눠 들어감) 모두 200인지 본다
url=$(curl -s 'http://localhost/api/products?status=all' | grep -o '"/images/[^"]*"' | head -1 | tr -d '"')
for i in $(seq 1 6); do curl -s -o /dev/null -w '%{http_code}\n' "http://localhost$url"; done
```

브라우저에서 기존 상품 이미지가 보이는지, 새 이미지 업로드 후 새로고침을 반복해도 계속 보이는지 확인한다.

### 6. 옛 PVC 삭제

며칠 운영해 문제가 없으면 지운다. **지우면 되돌릴 수 없다.**

```bash
kubectl -n auction delete pvc product-images
```
