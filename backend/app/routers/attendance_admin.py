"""관리자 근태 확인: 직출·직퇴 확인 대기, 의심 태그 미검토, 초과근무 신청 처리.
구현 시점: Phase 2
"""
from fastapi import APIRouter, Depends

from app.auth.roles import manager, get_ctx
from app.services import attendance_service as att
from app.services import leave_ot_service as lv

router = APIRouter(prefix="/admin")


@router.get("/attendance/pending")
def pending(ctx=Depends(get_ctx), me=Depends(manager)):
    return att.pending_view(ctx, me)


@router.get("/attendance/records")
def records(start: str, end: str, ctx=Depends(get_ctx), me=Depends(manager)):
    return att.records_view(ctx, me, start, end)


@router.get("/ot-requests")
def ot_list(start: str, end: str, ctx=Depends(get_ctx), me=Depends(manager)):
    return att.ot_view(ctx, me, start, end)


@router.post("/attendance/{pid}/confirm")
def confirm(pid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return att.review(ctx, admin, pid, True)


@router.post("/attendance/{pid}/reject")
def reject(pid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return att.review(ctx, admin, pid, False)


@router.post("/ot-requests/{rid}/approve")
def ot_approve(rid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return lv.decide_ot(ctx, admin, rid, True)


@router.post("/ot-requests/{rid}/reject")
def ot_reject(rid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return lv.decide_ot(ctx, admin, rid, False)


@router.get("/leave-requests")
def leave_list(start: str, end: str, ctx=Depends(get_ctx), me=Depends(manager)):
    return lv.leave_view(ctx, me, start, end)


@router.post("/leaves/{lid}/approve")
def leave_approve(lid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return lv.decide_leave(ctx, admin, lid, True)


@router.post("/leaves/{lid}/reject")
def leave_reject(lid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    return lv.decide_leave(ctx, admin, lid, False)


@router.post("/leaves/{lid}/cancel")
def leave_cancel(lid: str, ctx=Depends(get_ctx), admin=Depends(manager)):
    """관리자 취소: 마감 전이면 지난 날짜의 승인 휴가도 취소(원장 복원)."""
    from app.services import leave_request as lr
    return lr.cancel(ctx, admin, lid, as_admin=True)
