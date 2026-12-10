"""문서 번호 규칙(v4.84): '<이메일>_<문서유형>_<YYMMDD>_<####>'.
- 이메일: 그 기록의 주인. 문서의 uid(없으면 by_uid·by·asg 중 사용자 id 인 값) → 요청한 로그인 사용자 → 'system'.
- 문서유형: 컬렉션별 짧은 이름(TYPES). 표에 없으면 컬렉션 이름에서 '_' 를 뺀 값.
- YYMMDD: 만든 날(앱 시계 기준, 개발 시계 포함). ####: 같은 이메일·유형·날짜 안의 순번(9999 를 넘으면 자리가 늘어난다).
- 번호는 저장소가 한 곳(add / new_id)에서 매긴다. 조회용 고정 키(규칙·공휴일·일별 집계·1:1 방 등)는 이 규칙을 쓰지 않는다.
- 예전 형식의 문서 번호(p_xxx 등)는 그대로 둔다. 코드는 문서 번호의 모양에 기대지 않는다.
구현 시점: v4.84
"""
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
    """Firestore 문서 id 에 쓸 수 없는 '/' 를 바꾸고 소문자로."""
    e = str(email or "").strip().lower().replace("/", "_")
    return e or "system"


def day_part(clock=None) -> str:
    d = clock.now() if clock is not None else datetime.now(KST)
    return d.strftime("%y%m%d")
