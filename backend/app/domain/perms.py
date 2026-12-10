"""
PJT 역할과 권한 수준(차단·읽기·제안·승인). 서버(업무 영역)는 pjt(할일·단계)·budget(예산·발주)·docs·approval.
역할은 PM·PL 만 정해진 값이고, 그 외는 직접 적는 글(예: '백엔드 개발', 'QA', '구매 담당').
권한은 역할 글을 '권한 그룹'으로 묶어 적용한다: PM · PL · 구매(역할에 '구매' 포함) · 구성원(그 외).
기본값은 프로토타입 권한표(168~178행)를 그룹에 맞춘 것이고, 프로젝트마다 복사해 PM이 조정한다.
구현 시점: Phase 5
"""
FIXED_ROLES = ("PM", "PL")
GROUPS = ("PM", "PL", "구매", "구성원")
ROLE_MAX = 20
SERVERS = {"pjt": "프로젝트·할일", "budget": "예산·발주", "docs": "문서·결정", "approval": "전자결재"}
LV = {"none": 0, "read": 1, "propose": 2, "approve": 3}
LV_NAME = {"none": "차단", "read": "읽기", "propose": "제안", "approve": "승인"}


def default_perms() -> dict:
    return {
        "PM": {"pjt": "approve", "budget": "approve", "docs": "propose", "approval": "propose"},
        "PL": {"pjt": "propose", "budget": "propose", "docs": "propose", "approval": "read"},
        "구매": {"pjt": "read", "budget": "propose", "docs": "read", "approval": "read"},
        "구성원": {"pjt": "propose", "budget": "read", "docs": "read", "approval": "none"},
    }


def group_of(role: str | None) -> str | None:
    if not role:
        return None
    r = role.strip()
    if r in FIXED_ROLES:
        return r
    return "구매" if "구매" in r else "구성원"


def role_error(role) -> str | None:
    r = (role or "").strip() if isinstance(role, str) else ""
    if not r:
        return "역할을 입력하세요(PM·PL 또는 직접 기재)."
    if len(r) > ROLE_MAX:
        return f"역할은 {ROLE_MAX}자까지 적을 수 있습니다."
    return None


def normalize(perms: dict | None) -> dict:
    """예전 역할별 표(엔지니어·디자이너 등)는 버리고 그룹 4개로 맞춘다. 그룹 값은 유지."""
    base = default_perms()
    for g in GROUPS:
        if perms and isinstance(perms.get(g), dict):
            base[g] = {s: perms[g].get(s, base[g][s]) for s in SERVERS}
    return base


def level(perms: dict, role: str | None, srv: str) -> int:
    """역할의 서버별 권한 수준(숫자). 투입되지 않은 사람(role=None)은 0."""
    g = group_of(role)
    if not g:
        return 0
    return LV.get(normalize(perms)[g].get(srv, "none"), 0)
