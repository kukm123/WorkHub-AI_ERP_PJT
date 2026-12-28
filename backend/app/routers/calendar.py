"""다른 조직원의 캘린더를 고르기 위한 목록. 일정 본문은 외부 연동 전이라 프런트에 있다.
"""
from fastapi import APIRouter, Depends

from app.auth.roles import active_user, get_ctx
from app.domain.calendar_view import division_id, member_rows
from app.services.settings_service import load_cfg

router = APIRouter()


@router.get("/calendar/holidays")
def holidays(start: str, end: str, ctx=Depends(get_ctx), _=Depends(active_user)):
    """화면의 주간 칸이 칠할 공휴일. 등록된 날짜만 돌려준다."""
    if len(start) != 10 or len(end) != 10 or start > end:
        return []
    rows = [h for h in ctx.repo.find("holidays") if start <= (h.get("d") or "") <= end]
    rows.sort(key=lambda h: h["d"])
    return [{"d": h["d"], "n": h.get("n") or "공휴일"} for h in rows]


@router.get("/calendar/members")
def members(ctx=Depends(get_ctx), me=Depends(active_user)):
    cfg = load_cfg(ctx.repo)
    orgs = cfg["orgs"]
    hr = me.get("hr") or {}
    return {
        "division": division_id(orgs, hr.get("org")),
        "members": member_rows(me, ctx.repo.find("users"), orgs),
    }


@router.get("/calendar/directory")
def directory(ctx=Depends(get_ctx), _=Depends(active_user)):
    """v5.5b 일정 참석자를 조직도에서 고르기 위한 목록: 조직 트리 + 재직자 이름·직급·조직(인건비 등급·투입금은 넣지 않는다)."""
    from app.domain.regime import org_path, org_tree_order
    cfg = load_cfg(ctx.repo)
    orgs = [{"id": o["id"], "name": o["name"], "kind": o.get("kind", ""), "parent": o.get("parent"), "depth": d} for o, d in org_tree_order(cfg["orgs"])]
    people = [{"id": u["id"], "name": u["name"], "rank": (u.get("hr") or {}).get("rank", ""), "org": org_path(cfg, (u.get("hr") or {}).get("org")),
               "org_id": (u.get("hr") or {}).get("org")} for u in ctx.repo.find("users", order_by="name") if u.get("status") == "active" and u.get("name")]
    return {"orgs": orgs, "people": people}
