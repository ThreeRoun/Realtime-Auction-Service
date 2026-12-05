"""query_loki: LogQL로 로그를 조회한다. 로그 쿼리는 최신순 줄 목록, 지표 쿼리(count_over_time 등)는 시계열 요약.

- auction / monitoring 네임스페이스만 조회할 수 있다 (쿼리에 namespace 조건 필수).
- JSON 로그(엔진, 봇)는 level / message / 예외 첫 줄만 뽑아 줄인다.
- trace_id가 있는 줄은 끝에 trace_id=...를 남긴다 (get_trace로 그 요청의 트레이스를 연다).
"""
import json
import re
import time

from . import http
from .http import ToolError
from .prometheus import _labels, _num
from .timefmt import kst

MAX_QUERY_LENGTH = 1000
MAX_MINUTES = 180
MAX_LINES = 100
LINE_LIMIT = 400   # 메시지 + 예외 첫 줄(120자) + 근본 원인(150자)이 들어가게
TRACE_ID_LENGTH = 32
_TRACE_ID = re.compile(r"^[0-9a-fA-F]{32}$")
_TRACE_TAIL = re.compile(r" trace_id=[0-9a-f]{32}$")
_NAMESPACE = re.compile(r'namespace\s*(=|=~)\s*"(auction|monitoring|auction\|monitoring|monitoring\|auction)"')


def _clip(text: str, size: int) -> str:
    return text if len(text) <= size else text[:size] + "…"


def _compact(line: str) -> str:
    try:
        entry = json.loads(line)
    except ValueError:
        return line.strip()
    if not isinstance(entry, dict):
        return line.strip()
    level = entry.get("level") or entry.get("severity") or ""
    message = entry.get("message") or entry.get("msg") or ""
    # relay(pino)는 로그 종류를 event 필드에 남긴다 (예: redis_error)
    event = entry.get("event")
    prefix = f"[{event}] " if isinstance(event, str) and event else ""
    text = f"{level} {prefix}{message}".strip() or line.strip()
    # 상세 원인: 엔진(logstash)은 stack_trace, relay(pino)는 err(문자열, 또는 Error를 넘기면 객체)
    stack = entry.get("stack_trace") or entry.get("error") or entry.get("err") or ""
    if isinstance(stack, dict):
        stack = stack.get("stack") or stack.get("message") or json.dumps(stack, ensure_ascii=False)
    if stack:
        lines = str(stack).strip().splitlines()
        text += f" | {_clip(lines[0].strip(), 120)}"
        # 근본 원인은 보통 마지막 "Caused by:"에 있다 (예: UnknownHostException)
        causes = [l.strip() for l in lines[1:] if l.strip().startswith("Caused by:")]
        if causes:
            text += f" | {_clip(causes[-1], 150)}"
    # relay는 err 없이 reason만 남기는 경우도 있다 (예: server_error, reason=port_in_use)
    reason = entry.get("reason")
    if isinstance(reason, str) and reason:
        text += f" | reason={_clip(reason, 100)}"
    # trace_id(OTel 에이전트/SDK가 요청 처리 중인 로그에 넣는다)는 get_trace로 요청 경로를 여는 열쇠라
    # 줄을 자를 때도 잘리지 않게 맨 뒤에 따로 붙인다
    trace_id = entry.get("trace_id") or entry.get("traceId") or entry.get("trace.id")
    if isinstance(trace_id, str) and _TRACE_ID.match(trace_id):
        return f"{_clip(text, LINE_LIMIT)} trace_id={trace_id.lower()}"
    return text


def query(base_url: str, logql: str, minutes: int = 30, limit: int = 50) -> str:
    logql = (logql or "").strip()
    if not logql:
        raise ToolError("logql이 비어 있음")
    if len(logql) > MAX_QUERY_LENGTH:
        raise ToolError(f"logql이 너무 김 (최대 {MAX_QUERY_LENGTH}자)")
    if not _NAMESPACE.search(logql):
        raise ToolError('스트림 선택자에 namespace="auction" 또는 namespace="monitoring" 조건이 필요함')
    minutes = max(1, min(int(minutes), MAX_MINUTES))
    limit = max(1, min(int(limit), MAX_LINES))
    end = time.time()
    body = http.get_json(f"{base_url}/loki/api/v1/query_range", {
        "query": logql, "start": f"{(end - minutes * 60) * 1e9:.0f}", "end": f"{end * 1e9:.0f}",
        "limit": str(limit), "direction": "backward", "step": str(max(15, minutes * 60 // 30))})
    if body.get("status") != "success":
        raise ToolError(f"Loki 오류: {body.get('error', body)}")

    data = body.get("data", {})
    result = data.get("result", [])
    if data.get("resultType") == "matrix":      # 지표 쿼리
        lines = [f"최근 {minutes}분, 시계열 {len(result)}개"]
        for item in result[:15]:
            values = item.get("values", [])
            last = _num(values[-1][1]) if values else "?"
            peak = _num(str(max(float(v) for _, v in values))) if values else "?"
            lines.append(f"- {_labels(item.get('metric', {}))}: 최근={last}, 최대={peak}")
        return "\n".join(lines) if result else lines[0] + "\n(결과 없음)"

    entries = []
    for stream in result:
        labels = stream.get("stream", {})
        source = labels.get("pod") or labels.get("service") or ""
        for ts, line in stream.get("values", []):
            entries.append((int(ts), source, line))
    entries.sort(reverse=True)
    entries = entries[:limit]
    header = f"최근 {minutes}분, {len(entries)}줄 (최신순{', 상한 도달 - 범위를 좁혀서 다시 조회' if len(entries) == limit else ''})"
    if not entries:
        return header + "\n(로그 없음)"
    lines = [header]
    traced = False
    for ts, source, line in entries:
        text = _compact(line)
        # trace_id 꼬리는 _compact가 본문을 미리 잘라 두었으므로 그 길이만큼 더 허용한다
        has_trace = bool(_TRACE_TAIL.search(text))
        traced = traced or has_trace
        limit = LINE_LIMIT + (len(" trace_id=") + TRACE_ID_LENGTH + 1 if has_trace else 0)
        if len(text) > limit:
            text = text[:limit] + "…"
        lines.append(f"{kst(ts / 1e9, with_date=False)} [{source}] {text}")
    if traced:
        lines.append("(trace_id가 있는 줄은 get_trace로 그 요청의 구간별 소요 시간과 실패 구간을 볼 수 있다)")
    return "\n".join(lines)
