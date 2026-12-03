---
alert: DeployFailed
severity: critical
service: deploy
source: deploy-workflow      # 알람 규칙이 아니라 배포 워크플로(deploy-baseline.yml)의 report-failure job이 보낸다
---

# DeployFailed

## 의미와 영향

baseline 브랜치 배포 워크플로(`.github/workflows/deploy-baseline.yml`)의 job이 실패했다.

| 실패한 job | 사용자 영향 |
| --- | --- |
| `build-and-push` | 없음. 클러스터에는 손대지 않았다 (이전 버전이 계속 서비스 중) |
| `deploy` | 자동 롤백이 **성공**했으면 이전 버전으로 서비스 중. 롤백이 **실패**했으면 서비스 장애 가능 → 가장 먼저 대응 |
| `deploy-monitoring` | 앱은 영향 없음. 모니터링·알람·트리아지 봇이 일부 동작하지 않을 수 있다 |

- 새 커밋은 배포되지 않은 상태다. 고치기 전까지 같은 커밋을 다시 실행해도 같은 이유로 실패할 가능성이 높다.
- Discord 메시지에는 실패한 step, 롤백 결과, 워크플로 로그 발췌, 롤백 전에 수집한 클러스터 상태가 같이 붙는다.

## 확인

### C1. 실패 유형 나누기 (메시지에 첨부된 실패 step과 로그)

| 실패한 job › step | 유형 | 다음 |
| --- | --- | --- |
| `build-and-push` › Build and push | 이미지 빌드 실패 (컴파일 오류, Dockerfile, 의존성 다운로드) | C2 → 조치 A |
| `build-and-push` › Login to GHCR | GHCR 로그인/권한 문제 | 조치 F |
| `deploy` › Check cluster access | kubeconfig 없음, `auction-secret`/`ghcr-secret` 없음, S3 키 누락 | 조치 E |
| `deploy` › Apply manifests | 매니페스트 오류 또는 API 서버 응답 없음 | C2, C3 → 조치 A |
| `deploy` › Wait for rollout | 새 Pod가 Ready가 되지 못함 (이미지 pull, 기동 실패, probe 실패, 자원 부족) | C3, C4, C5 |
| `deploy` › Smoke test | Pod는 떴지만 Ingress로 `/`나 `/api/products`가 실패 | C4, C6 |
| `deploy` › Roll back to previous images | **롤백 실패** | 조치 G (가장 먼저) |
| `deploy-monitoring` › 아무 step | 모니터링 스택 문제 | C3(monitoring) → 조치 H |

### C2. 워크플로 로그 발췌 (메시지에 첨부)

`##[error]` 줄과 그 앞 출력에서 실제 에러를 찾는다.

- Gradle: `Compilation failed`, `error:` 줄의 파일:줄 번호. 이미지 빌드는 `bootJar`만 실행하므로 테스트 실패는 여기서 나지 않는다 (테스트는 PR의 CI에서 돈다).
- Docker: `failed to solve`, `COPY failed`, 네트워크 오류(`i/o timeout`, `TLS handshake`)면 일시적 오류일 수 있다.
- kubectl: `error validating`, `field is immutable`, `the server could not find the requested resource`.
- rollout: `exceeded its progress deadline` 또는 `timed out waiting for the condition` → 어떤 리소스에서 멈췄는지 확인.

### C3. 롤백 전 Pod 상태와 이벤트 (메시지에 첨부) / 남아 있는 이벤트 `[도구: k8s_status]`

첨부된 "Pod 상태 (롤백 전)"과 "Ready가 아닌 Pod"에서 새 이미지(커밋 SHA 태그) Pod의 상태를 본다.
롤백 뒤에도 이벤트는 약 1시간 남아 있으므로 `auction` 네임스페이스 events에서 같은 Pod 이름으로 다시 볼 수 있다.

| 보이는 상태 / 이벤트 | 의미 | 다음 |
| --- | --- | --- |
| `ImagePullBackOff` / `ErrImagePull`, `401`/`unauthorized` | GHCR pull Secret(PAT) 만료 | 조치 D |
| `ImagePullBackOff`, `not found`/`manifest unknown` | 이미지 태그 없음 (build-and-push 일부 실패) | 조치 A |
| `CrashLoopBackOff`, `Error` | 기동 중 죽음 | C4 |
| 마지막 종료 사유 `OOMKilled` | 메모리 limit 초과 (새 코드가 메모리를 더 씀) | C4 → 조치 B |
| `Running`인데 Ready 아님, `Unhealthy`(Readiness/Startup probe failed) | 기동이 느리거나 헬스 체크 실패 | C4 → 조치 B |
| `Pending`, `FailedScheduling` (Insufficient memory/cpu) | 롤링 업데이트 중 새 Pod 자리가 없음 | 조치 C |
| `FailedMount`, `CreateContainerConfigError` | Secret/ConfigMap 키 누락 | 조치 E |

```bash
kubectl -n auction get events --sort-by=.lastTimestamp | tail -30
```

### C4. 실패한 Pod의 로그 `[도구: query_loki]`

롤백으로 Pod가 사라져도 로그는 Loki에 남아 있다. 실패 시각 전후 15분, 새 Pod 이름(C3)으로 찾는다.

```logql
{namespace="auction", service="auction-engine"} | json | level="ERROR"
{namespace="auction", pod="<새 Pod 이름>"}
```

엔진 기동 실패의 흔한 원인:

- Flyway 마이그레이션 실패 (`FlywayException`, `Migration ... failed`, `checksum mismatch`) → 조치 A (새 마이그레이션 파일 확인)
- 스키마 검증 실패 (`Schema-validation: missing column`) → 엔티티와 마이그레이션 불일치 → 조치 A
- 빈 생성 실패 (`UnsatisfiedDependencyException`, `Could not resolve placeholder`) → 새 설정값이 ConfigMap/Secret에 없음 → 조치 E 또는 A
- DB/Redis/S3 연결 실패 (`Connection refused`, `UnknownHostException`) → C5

### C5. 의존 서비스 상태 `[도구: k8s_status]`

`auction` 네임스페이스의 `auction-db`, `auction-redis`, `auction-s3` 상태. 배포와 무관하게 의존 서비스가 죽어 있으면
새 Pod도 Ready가 되지 못한다. 이 경우는 배포가 아니라 그 서비스의 문제다 ([KubeStatefulSetReplicasUnavailable](KubeStatefulSetReplicasUnavailable.md)).

### C6. 스모크 테스트 실패 `[도구: query_prometheus]`

Pod는 Ready인데 `curl http://localhost/` 또는 `/api/products`가 실패했다.

- 로그 발췌의 curl 에러: `(22) ... 404/502/503` → Ingress 라우팅 또는 백엔드 에러, `(7) Failed to connect` → Traefik 문제
- 배포 시각의 엔진 5xx: `sum(rate(http_server_requests_seconds_count{job="auction-engine", status=~"5.."}[1m]))`
- 엔진 ERROR 로그(C4)에서 `/api/products` 요청 처리 중 예외

## 조치

### A. 코드·매니페스트 문제 → 원인 커밋을 고치는 PR

- **조건**: C2/C4에서 새 커밋의 코드, 마이그레이션, Dockerfile, 매니페스트가 원인이고, 자동 롤백이 성공했거나 build-and-push 단계에서 실패함
- **실행**: 서비스는 이전 버전으로 돌고 있으므로 급하지 않다. 원인 PR 작성자에게 공유하고, 수정 PR 또는 revert PR을 baseline에 올린다.
  머지되면 배포가 다시 실행된다.
- **주의**
  - 새 Flyway 마이그레이션이 **이미 적용된 뒤** 엔진 기동이 실패했다면, 이전 버전 엔진이 바뀐 스키마로 기동하지 못할 수 있다 (`ddl-auto=validate`).
    롤백 후 엔진 Pod가 Ready인지 반드시 확인하고, 아니면 조치 G로 간다.
  - 이미 적용된 마이그레이션 파일은 수정하지 않는다 (checksum 불일치). 새 버전 파일로 고친다.

### B. 기동 시간·메모리 문제 → 매니페스트의 probe/리소스 조정 PR

- **조건**: C3/C4에서 `OOMKilled`, 또는 startup/readiness probe 실패인데 로그에는 기동이 진행 중이었음 (예외 없이 느림)
- **실행**: `k8s/base/<앱>.yaml`의 `resources.limits.memory` 또는 `startupProbe.failureThreshold`를 조정하는 PR을 올린다.
  엔진의 startupProbe는 5초 × 36회(약 3분)까지 기다린다.
- **주의**: 서버 메모리 여유를 먼저 본다 (Grafana "클러스터 · 서버" 대시보드). 롤링 업데이트 중에는 새 Pod와 이전 Pod가 같이 떠 있다.

### C. 자원 부족(Pending) → 담당자 판단

- **조건**: C3에서 `FailedScheduling` (Insufficient memory/cpu)
- **실행**: `kubectl describe node | grep -A8 "Allocated resources"`로 요청량을 보고 담당자와 어떤 Pod의 requests를 줄일지 정한다.
  자동으로 할 수 있는 안전한 조치가 없다.

### D. GHCR pull 인증 만료 → ghcr-secret 갱신 후 재실행

- **조건**: C3에서 `ImagePullBackOff`이고 이벤트에 `401`/`unauthorized`/`denied`
- **실행**: [k8s/README.md](../../k8s/README.md) "사전 준비 2"의 `ghcr-secret` 명령으로 `read:packages` 권한 PAT를 새로 넣고
  (`--dry-run=client -o yaml | kubectl apply -f -`), GitHub Actions에서 실패한 실행을 **Re-run failed jobs** 한다.
- **주의**: 모니터링 네임스페이스의 `ghcr-secret`은 다음 배포 때 자동으로 복사된다.

### E. 서버 사전 설정 누락 → Secret/kubeconfig 설정 후 재실행

- **조건**: `Check cluster access` 실패, 또는 C3에서 `CreateContainerConfigError`/`FailedMount` (Secret 키 없음)
- **실행**: 로그의 `::error::` 메시지가 가리키는 [k8s/README.md](../../k8s/README.md) 항목을 진행한다 (kubeconfig, `auction-secret`, `ghcr-secret`, S3 키).
  새 커밋이 새 Secret 키를 요구하는 경우라면 PR 설명에 서버 작업이 적혀 있는지 확인하고 그 작업을 한다. 끝나면 Re-run.
- **주의**: Secret 값은 Discord나 이슈에 붙이지 않는다.

### F. GitHub 쪽 문제(GHCR 로그인, runner) → 상태 확인 후 재실행

- **조건**: Login to GHCR 실패, runner 연결 끊김(`The self-hosted runner lost communication`), 네트워크 일시 오류(C2)
- **실행**: [GitHub Status](https://www.githubstatus.com/)와 서버의 runner 서비스 상태를 확인하고 Re-run failed jobs.
  self-hosted runner가 오프라인이면 서버에서 runner 서비스를 재시작한다 (`sudo ./svc.sh status` / `start`, runner 설치 폴더).

### G. 롤백 실패 → 수동 복구 (가장 먼저)

- **조건**: rollback 결과가 실패, 또는 롤백 후에도 auction 네임스페이스 Pod가 Ready 아님
- **실행**:

  ```bash
  kubectl -n auction get pods
  kubectl -n auction rollout history deploy/auction-engine
  # 마지막으로 정상이던 revision으로 (history에서 이미지 SHA 확인)
  kubectl -n auction rollout undo deploy/auction-engine --to-revision=<N>
  kubectl -n auction rollout status deploy/auction-engine --timeout=300s
  ```

- **주의**: 원인이 이미 적용된 DB 마이그레이션이면 이전 버전도 기동하지 못한다. 이때는 DB를 건드리지 말고 담당자와 상의한다
  ([README 공통 원칙 3](README.md#공통-원칙)). 서비스 장애 중이면 Discord에 "누가/무엇을/언제"를 남긴다.

### H. 모니터링 스택 배포 실패 → 해당 컴포넌트 확인

- **조건**: `deploy-monitoring` job 실패
- **실행**: 로그 발췌에서 멈춘 Deployment를 확인하고 `kubectl -n monitoring get pods`, `kubectl -n monitoring describe pod <이름> | tail -30`.
  설정 파일 문법 오류면 수정 PR(CI의 k8s-validate가 대부분 미리 잡는다), Secret 누락(`grafana-admin`)이면 k8s/README.md "사전 준비 3".
- **주의**: 이 경우 트리아지 봇 자체가 내려가 있을 수 있어, 이 분석 대신 워크플로가 보낸 짧은 실패 알림만 올 수 있다.

## 해소 확인

- GitHub Actions에서 같은 커밋(또는 수정 커밋)의 배포 워크플로가 모든 job 성공
- `kubectl -n auction get deploy -o wide`의 이미지 태그가 새 커밋 SHA이고 READY가 목표 replica와 같음
- 서버에서 `curl -s -o /dev/null -w '%{http_code}\n' http://localhost/api/products` → 200

## 관련

- 배포 직후 알람이 뜨면 [AuctionEngineDown](AuctionEngineDown.md)의 C3(최근 배포 여부)
- 배포 파이프라인 설명: [k8s/README.md](../../k8s/README.md) "자동 배포 (CI)", 트리아지 봇: [monitoring/triage-bot/README.md](../../monitoring/triage-bot/README.md)
