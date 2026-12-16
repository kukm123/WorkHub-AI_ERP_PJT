"""문서 번호: '<YYMMDD>_<이메일아이디>_<####>'.
- 이메일아이디: 기록 주인 이메일의 @ 앞. 문서의 uid(없으면 by_uid·by·asg) → 요청한 로그인 사용자 → 'system'.
- YYMMDD: 만든 날(앱 시계, 개발 시계 포함). ####: 같은 컬렉션·같은 날·같은 이메일아이디 안의 순번(9999 를 넘으면 자리가 늘어난다).
- 번호는 저장소가 한 곳(add / new_id)에서 매긴다. 조회용 고정 키(규칙·공휴일·일별 집계·1:1 방 등)는 이 규칙을 쓰지 않는다.
- 예전 형식('<이메일>_<문서유형>_<YYMMDD>_<####>', p_xxx 등)은 바꾸지 않는다. 새 번호만 이 형식이다.
"""
import re
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone

# 요청한 로그인 사용자 id — main.py 의 미들웨어가 요청마다 넣는다(작업 스레드로 복사돼 전달된다)
actor_uid: ContextVar = ContextVar("actor_uid", default=None)

TYPES = {
    "users": "user", "punches": "punch", "leaves": "leave", "ot_requests": "ot", "comp_ledger": "comp",
    "leave_ledger": "leaveledger", "payroll_items": "payroll", "cal_events": "event", "my_todos": "todo",
    "projects": "pjt", "tasks": "task", "orders": "order", "gates": "gate", "proposals": "proposal",
    "budget_ledger": "budget", "pjt_msgs": "pjtmsg", "pjt_files": "pjtfile", "my_files": "myfile",
    "approvals": "approval", "dm_msgs": "dm", "dm_sums": "dmsum", "rag_sets": "ragset", "rag_files": "ragfile",
    "ai_connections": "aiconn", "sites": "site", "orgs": "org", "clients": "client", "audit": "audit", "error_log": "error",
}
OWNER_FIELDS = ("uid", "by_uid", "by", "asg")
KST = timezone(timedelta(hours=9))


def doc_type(coll: str) -> str:
    return TYPES.get(coll) or coll.replace("_", "")


def clean_email(email) -> str:
    """주인 이메일. Firestore 문서 id 에 쓸 수 없는 '/' 를 바꾸고 소문자로."""
    e = str(email or "").strip().lower().replace("/", "_")
    return e or "system"


def email_id(email) -> str:
    """문서 번호에 쓰는 이메일아이디. 'kim@corp.kr' → 'kim', 'seoyeon.kim@company.kr' → 'seoyeon.kim'."""
    local = clean_email(email).split("@", 1)[0]
    local = re.sub(r"[^a-z0-9._-]", "_", local).strip("._")
    return local or "system"


def day_part(clock=None) -> str:
    d = clock.now() if clock is not None else datetime.now(KST)
    return d.strftime("%y%m%d")
