"""모델 출력 검증: 제안은 화이트리스트 명령·허용 문자만 통과시킨다(프롬프트 인젝션으로 임의 명령이 만들어지지 않게).
사용자 입력·대화 이력은 길이를 제한하고 역할을 정리해 API 형식에 맞춘다.
구현 시점: Phase 6
"""
import re

from app.agent.tools import NO_ARGS, PROPOSABLE

_ARGS_OK = re.compile(r"^[0-9가-힣/\-\.:~ ]{0,30}$")
_OT_ARGS_OK = re.compile(r"^[0-9A-Za-z가-힣/\-\.:~ ,()·&+]{0,120}$")      # /연장 은 뒤에 '사유 …' 가 붙는다
_AUTO_ARGS_OK = re.compile(r"^[0-9가-힣/\-:~=+ ]{0,80}$")      # /자동출퇴근 설정 토큰(출근=08:30~/10 등)만 = + 와 80자


def clean_proposal(tool: dict | None) -> dict | None:
    if not tool or tool.get("name") != "propose_command":
        return None
    inp = tool.get("input") or {}
    cmd = str(inp.get("command", "")).strip()
    if cmd not in PROPOSABLE:
        return None
    args = "" if cmd in NO_ARGS else str(inp.get("args", "")).strip()
    if not {"/자동출퇴근": _AUTO_ARGS_OK, "/연장": _OT_ARGS_OK}.get(cmd, _ARGS_OK).match(args):
        return None
    summary = str(inp.get("summary", "")).strip()[:80] or cmd
    return {"command": cmd, "args": args, "summary": summary}


def build_messages(history, text: str, max_history: int, max_chars: int) -> list:
    """대화 이력(최근 max_history 개) + 이번 메시지 → Messages API 형식(user 로 시작, 같은 역할은 합침)."""
    msgs = []
    for h in (history or [])[-max_history:]:
        role = "assistant" if h.get("role") == "assistant" else "user"
        t = str(h.get("text", "")).strip()[:max_chars]
        if not t:
            continue
        if msgs and msgs[-1]["role"] == role:
            msgs[-1]["content"] += "\n" + t
        else:
            msgs.append({"role": role, "content": t})
    # 사용자 말이 이력에 없으면(슬래시 질문이 빠지면 직전 되묻기만 남음) 그 답을 지우지 않고 이번 말에 붙인다.
    if msgs and all(m["role"] != "user" for m in msgs):
        text = "[직전 답변]\n" + "\n".join(m["content"] for m in msgs) + "\n" + text
        msgs = []
    else:
        while msgs and msgs[0]["role"] != "user":
            msgs.pop(0)
    if msgs and msgs[-1]["role"] == "user":
        msgs[-1]["content"] += "\n" + text
    else:
        msgs.append({"role": "user", "content": text})
    return msgs
