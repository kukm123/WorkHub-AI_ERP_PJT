"""운영 모니터링 조회(전사 관리자·소유자): 오류 코드, 접속 시간(일 최초·마지막), 사용자별 AI 토큰(일간).
구현 시점: Phase 7
"""
from fastapi import APIRouter, Depends

from app import monitor
from app.auth.roles import admin_or_owner, get_ctx
from app.domain.dates import is_date
from app.errors import bad_request

router = APIRouter(prefix="/admin/monitor")


def _day(ctx, day):
    day = day or ctx.clock.today()
    if not is_date(day):
        raise bad_request("날짜 형식이 올바르지 않습니다.")
    return day


@router.get("/errors")
def errors(day: str | None = None, ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return monitor.errors_view(ctx, _day(ctx, day))


@router.get("/access")
def access(day: str | None = None, ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return monitor.access_view(ctx, _day(ctx, day))


@router.get("/ai")
def ai(day: str | None = None, ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return monitor.ai_view(ctx, _day(ctx, day))
