"""my AI 로 다른 사람 기록을 조회할 수 있는지(v4.82, 순수 판정).
- 조회하는 사람·조회되는 사람 모두 '설정 › 내 계정 › my AI 서버 조회 허용'을 켜야 한다(개인 동의).
- 범위: 같은 팀(파트는 상위 팀으로 묶음) 사이. 대표(직급이 '대표'로 시작)와 수퍼관리자(소유자)는 전체.
구현 시점: v4.82
"""
from app.domain.todo_assign import _team_id

ALL_ROLES = ("owner",)
ALL_RANK_PREFIX = ("대표",)


def sees_all(user: dict) -> bool:
    rank = (user.get("hr") or {}).get("rank") or ""
    return user.get("role") in ALL_ROLES or rank.startswith(ALL_RANK_PREFIX)


def same_team(a: dict, b: dict, orgs: list) -> bool:
    by_id = {o["id"]: o for o in orgs}
    ta = _team_id(by_id, (a.get("hr") or {}).get("org"))
    tb = _team_id(by_id, (b.get("hr") or {}).get("org"))
    return bool(ta) and ta == tb


def check(viewer: dict, target: dict, orgs: list) -> str:
    """'' 이면 허용, 아니면 막힌 이유 코드: viewer_off · target_off · scope."""
    if viewer["id"] == target["id"]:
        return ""
    if not viewer.get("ai_share"):
        return "viewer_off"
    if not (sees_all(viewer) or same_team(viewer, target, orgs)):
        return "scope"
    if not target.get("ai_share"):
        return "target_off"
    return ""
