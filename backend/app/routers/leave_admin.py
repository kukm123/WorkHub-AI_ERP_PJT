"""연차 관리(관리자·소유자): 직원별 부여·잔여 현황, 자동 부여 실행, 조정, 규칙 조회·수정(규칙 수정은 소유자).
구현 시점: Phase 3
"""
from fastapi import APIRouter, Depends

from app.auth.roles import admin_or_owner, get_ctx, manager, owner_only
from app.domain.dates import is_date
from app.errors import bad_request
from app.services import leave_accrual_service as acc

router = APIRouter(prefix="/admin")


@router.get("/leave-status")
def status(on: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    on = on or ctx.clock.today()
    if not is_date(on):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return {"on": on, "rules": acc.rules(ctx), "rows": acc.status_rows(ctx, on, me)}


@router.post("/leave-accrual/run")
def run(ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    from app.audit import record
    n = acc.run_all(ctx)
    record(ctx, admin, "연차 자동 부여 실행", None, f"신규 부여 {n}건")
    return {"made": n}


@router.post("/leave-ledger/adjust")
def adjust(b: dict, ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    return acc.adjust(ctx, admin, b.get("uid"), b.get("days"), b.get("reason"))


@router.get("/leave-rules")
def get_rules(ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return acc.rules(ctx)


@router.put("/leave-rules")
def put_rules(b: dict, ctx=Depends(get_ctx), owner=Depends(owner_only)):
    return acc.update_rules(ctx, owner, b)
