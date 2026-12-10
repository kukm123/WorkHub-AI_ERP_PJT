"""주간 마감·월 수당·휴가 잔여 현황 (관리자·소유자).
구현 시점: Phase 3
"""
from fastapi import APIRouter, Depends

from app.auth.roles import admin_or_owner, get_ctx, manager
from app.domain.dates import is_date, monday_of
from app.errors import bad_request
from app.services import week_close_service as svc

router = APIRouter(prefix="/admin")


@router.get("/weeks")
def overview(mon: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.overview(ctx, mon or monday_of(ctx.clock.today()), me)


@router.post("/weeks/close-all")
def close_all(mon: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return svc.close_all(ctx, admin, mon)


@router.post("/weeks/{uid}/close")
def close(uid: str, mon: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return svc.close_week(ctx, admin, uid, mon)


@router.get("/payroll")
def payroll(month: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    month = month or ctx.clock.today()[:7]
    if len(month) != 7 or not is_date(month + "-01"):
        raise bad_request("월 형식은 YYYY-MM 입니다.")
    return svc.payroll(ctx, month, me)


@router.get("/leave-balances")
def balances(on: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    on = on or ctx.clock.today()
    if not is_date(on):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return svc.balances(ctx, on, me)
