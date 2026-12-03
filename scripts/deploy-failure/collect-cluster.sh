#!/usr/bin/env bash
# 배포 실패 직후, 자동 롤백 "전"에 클러스터 상태를 수집해 monitoring 네임스페이스의 Secret에 잠시 보관한다.
# 롤백하면 실패한 Pod와 그 상태/이전 컨테이너 로그가 사라지므로 먼저 남겨 둔다.
# 같은 실행의 report-failure job(report.py)이 읽어서 트리아지 봇에 보내고 지운다.
#
#   collect-cluster.sh <앱 네임스페이스> <Secret 이름>
#
# - 아티팩트 대신 클러스터 Secret에 두는 이유: Pod 로그가 들어가므로 저장소를 읽을 수 있는 누구나 받을 수 있는
#   GitHub 아티팩트에 올리지 않는다.
# - 실패해도 배포 job 결과에 영향을 주지 않게 워크플로에서 continue-on-error로 실행한다.
set -u

ns="$1"
secret="$2"
store_ns="${STORE_NAMESPACE:-monitoring}"
max_pods=3
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

kubectl -n "$ns" get pods -o wide > "$out/pods.txt" 2>&1
kubectl -n "$ns" get events --field-selector type=Warning --sort-by=.lastTimestamp 2>&1 | tail -n 30 > "$out/events.txt"
kubectl -n "$ns" get deploy,statefulset -o wide > "$out/workloads.txt" 2>&1

# Ready가 아닌 Pod (완료된 Job Pod 제외): 컨테이너 상태 요약, 이벤트, 로그(현재 + 직전 컨테이너)
not_ready=$(kubectl -n "$ns" get pods --field-selector=status.phase!=Succeeded \
  -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.status.containerStatuses[*].ready}{"\n"}{end}' 2>/dev/null \
  | awk '{ ok = (NF > 1); for (i = 2; i <= NF; i++) if ($i != "true") ok = 0; if (!ok) print $1 }' \
  | head -n "$max_pods")

for pod in $not_ready; do
  {
    echo "# kubectl describe pod $pod (상태 부분)"
    # env는 값이 노출될 수 있어 빼고, 상태 관련 줄과 Events만 남긴다
    kubectl -n "$ns" describe pod "$pod" 2>&1 \
      | grep -E '^\s*(Status|Image|State|Reason|Message|Last State|Exit Code|Ready|Restart Count|Started|Finished):' \
      | head -n 40
    echo
    kubectl -n "$ns" describe pod "$pod" 2>&1 | sed -n '/^Events:/,$p' | tail -n 15
    echo
    echo "# kubectl logs $pod --tail=60 (현재 컨테이너)"
    kubectl -n "$ns" logs "$pod" --all-containers --tail=60 2>&1 | tail -n 60
    echo
    echo "# kubectl logs $pod --previous --tail=60 (직전에 죽은 컨테이너)"
    kubectl -n "$ns" logs "$pod" --all-containers --previous --tail=60 2>&1 | tail -n 60
  } > "$out/pod-$pod.txt"
done

kubectl -n "$store_ns" create secret generic "$secret" --from-file="$out" \
  --dry-run=client -o yaml \
  | kubectl label --local -f - app.kubernetes.io/name=deploy-failure-context -o yaml \
  | kubectl apply -f - > /dev/null
echo "클러스터 상태를 $store_ns/$secret 에 보관했습니다 (Ready가 아닌 Pod: ${not_ready:-없음})"
