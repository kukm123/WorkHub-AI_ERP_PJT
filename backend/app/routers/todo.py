"""투두 지시 대상. 저장은 아직 프런트(외부 연동 전)이고, 누구를 고를 수 있는지만 서버가 정한다.
"""
from fastapi import APIRouter, Depends

from app.auth.roles import active_user, get_ctx
from app.domain.todo_assign import assignable_ids
from app.services.settings_service import load_cfg

router = APIRouter()


@router.get("/todo/assignees")
def assignees(ctx=Depends(get_ctx), me=Depends(active_user)):
    cfg = load_cfg(ctx.repo)
    users = ctx.repo.find("users")
    allow = set(assignable_ids(me, users, cfg["orgs"]))
    out = []
    for u in users:
        if u["id"] not in allow:
            continue
        hr = u.get("hr") or {}
        rank = hr.get("rank") or ""
        name = u.get("name") or ""
        out.append({"id": u["id"], "name": name, "rank": rank, "label": (name + (" " + rank if rank else "")).strip()})
    return sorted(out, key=lambda x: x["label"])
