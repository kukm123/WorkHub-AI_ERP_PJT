"""직원: 초과근무 신청, 휴가 등록, 잔여 조회.
구현 시점: Phase 3
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.errors import bad_request
from app.domain.dates import is_date
from app.services import leave_ot_service as svc

router = APIRouter()


class OtIn(BaseModel):
    date: str
    start: str
    end: str
    reason: str = ""


class LeaveBody(BaseModel):
    date: str
    type: str
    hours: float
    half: str | None = None      # 반차(4h)일 때 'am'(오전) | 'pm'(오후)


@router.post("/ot-requests")
def create_ot(b: OtIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.create_ot(ctx, user, b.date, b.start, b.end, b.reason)


@router.get("/ot-requests")
def my_ot(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.my_ot(ctx, user["id"])


@router.post("/leaves")
def add_leave(b: LeaveBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.add_leave(ctx, user, b.date, b.type, b.hours, b.half)


@router.get("/leaves")
def my_leaves(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.my_leaves(ctx, user["id"])


@router.get("/leaves/balance")
def balance(on: str | None = None, ctx=Depends(get_ctx), user=Depends(active_user)):
    on = on or ctx.clock.today()
    if not is_date(on):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return svc.balance(ctx, user, on)
