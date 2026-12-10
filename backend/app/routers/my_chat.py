"""my AI 대화 동기화(본인 전용): GET /me/chat · PUT /me/chat/{day} · DELETE /me/chat
구현 시점: v4.37
"""
from fastapi import APIRouter, Depends

from app.auth.roles import active_user, get_ctx
from app.services import my_chat_service as svc

router = APIRouter(prefix="/me/chat")


@router.get("")
def days(ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.list_days(ctx, me)


@router.put("/{day}")
def put_day(day: str, b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return svc.put_day(ctx, me, day, b)


@router.delete("")
def clear(ctx=Depends(get_ctx), me=Depends(active_user)):
    svc.clear(ctx, me)
    return {"ok": True}
