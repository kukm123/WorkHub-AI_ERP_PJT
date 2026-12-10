"""감사 로그 조회 (관리자·소유자).
구현 시점: Phase 1
"""
from fastapi import APIRouter, Depends

from app.auth.roles import admin_or_owner, get_ctx
from app.services import audit_service

router = APIRouter(prefix="/admin")


@router.get("/audit")
def audit(limit: int = 100, ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return audit_service.recent(ctx, min(max(limit, 1), 500))
