"""AI 연결 설정(소유자 전용): GET /admin/ai · POST/PATCH/DELETE /admin/ai/connections · POST /admin/ai/connections/{id}/test · PUT /admin/ai/routing
구현 시점: v4.32 (AI 연결 설정)
"""
from fastapi import APIRouter, Depends

from app.auth.roles import get_ctx, owner_only
from app.services import ai_admin_service as svc

router = APIRouter(prefix="/admin/ai")


@router.get("")
def view(ctx=Depends(get_ctx), _=Depends(owner_only)):
    return svc.view(ctx)


@router.post("/connections")
def create(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.create(ctx, me, b)


@router.patch("/connections/{cid}")
def update(cid: str, b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.update(ctx, me, cid, b)


@router.delete("/connections/{cid}")
def delete(cid: str, ctx=Depends(get_ctx), me=Depends(owner_only)):
    svc.delete(ctx, me, cid)
    return {"ok": True}


@router.post("/connections/{cid}/test")
def test(cid: str, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.test(ctx, me, cid)


@router.put("/routing")
def routing(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.set_routing(ctx, me, b)
