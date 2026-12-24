"""직원: 초과근무 신청, 휴가 등록, 잔여 조회.
구현 시점: Phase 3
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.errors import bad_request
from app.domain.dates import is_date
from app.services import leave_ot_service as svc
from app.services import leave_request as lr

router = APIRouter()


class OtIn(BaseModel):
    date: str
    start: str
    end: str
    reason: str = ""


class LeaveBody(BaseModel):
    """v4.98: date(시작) ~ end(끝, 없으면 하루). part = 첫날 day|am|pm, end_part = 끝날 day|am.
    unit='hours' 이면 보상휴가 시간 단위(hours = 0.5 단위, pos = start 출근 늦춤 | end 일찍 퇴근).
    예전 형식(hours 8 = 종일, 4 + half = 반차)도 받는다."""
    date: str
    type: str
    end: str | None = None
    part: str | None = None
    end_part: str | None = None
    unit: str | None = None
    hours: float | None = None
    pos: str | None = None
    half: str | None = None      # 예전 형식: 반차일 때 'am'(오전) | 'pm'(오후)


def _kw(b: LeaveBody) -> dict:
    kw = {"ltype": b.type, "start": b.date, "end": b.end}
    if b.unit == "hours":
        return {**kw, "hours": b.hours, "pos": b.pos}
    if b.part or b.end:
        return {**kw, "start_part": b.part or "day", "end_part": b.end_part or "day"}
    if b.hours is None or float(b.hours) >= 8:
        return {**kw, "start_part": "day"}
    if b.half not in ("am", "pm"):
        raise bad_request("반차는 오전 또는 오후를 선택하세요.")
    return {**kw, "start_part": b.half}


@router.post("/ot-requests")
def create_ot(b: OtIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.create_ot(ctx, user, b.date, b.start, b.end, b.reason)


@router.post("/ot-requests/preview")
def preview_ot(b: OtIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    """저장하지 않고 검사만: 겹치는 신청(409)과 주의(warn)."""
    return svc.check_ot(ctx, user, b.date, b.start, b.end)


@router.post("/ot-requests/{rid}/cancel")
def cancel_ot(rid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.cancel_ot(ctx, user, rid)


@router.get("/ot-requests")
def my_ot(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.my_ot(ctx, user["id"])


@router.post("/leaves")
def add_leave(b: LeaveBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    r = lr.request(ctx, user, **_kw(b))
    return {**r.pop("first"), **r}


@router.post("/leaves/preview")
def preview_leave(b: LeaveBody, ctx=Depends(get_ctx), user=Depends(active_user)):
    """저장하지 않고 검사만: 날짜별 내역, 지금 잔여 → 승인 뒤 잔여."""
    return lr.preview(ctx, user, **_kw(b))


@router.post("/leaves/{lid}/cancel")
def cancel_leave(lid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return lr.cancel(ctx, user, lid)


@router.get("/leaves")
def my_leaves(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.my_leaves(ctx, user["id"])


@router.get("/leaves/balance")
def balance(on: str | None = None, ctx=Depends(get_ctx), user=Depends(active_user)):
    on = on or ctx.clock.today()
    if not is_date(on):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return svc.balance(ctx, user, on)
