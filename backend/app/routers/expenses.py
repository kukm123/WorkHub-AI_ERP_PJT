"""내 경비. 브라우저 저장 대신 컬렉션 expenses.
"""
from fastapi import APIRouter, Depends

from app.auth.roles import active_user, get_ctx
from app.services import expense_service as svc

router = APIRouter()


@router.get("/expenses")
def board(ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.board(ctx, me)


@router.post("/expenses/import")
def import_bag(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.import_bag(ctx, me, b or {})


@router.post("/expenses/months")
def close_month(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.close_month(ctx, me, (b or {}).get("month"), need_checked=True)


@router.post("/expenses")
def add(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.add(ctx, me, b or {})


@router.delete("/expenses/{eid}")
def remove(eid: str, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.remove(ctx, me, eid)


@router.patch("/expenses/{eid}")
def set_on(eid: str, b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.set_on(ctx, me, eid, (b or {}).get("on"))
