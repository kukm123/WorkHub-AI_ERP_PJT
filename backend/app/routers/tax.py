"""홈택스 매입·매출: 연결 설정(소유자·담당자), 담당자 지정(소유자), 조회(소유자·전사 관리자·담당자), 예약 수집."""
from fastapi import APIRouter, Depends, Request

from app.auth.roles import active_user, get_ctx, owner_only
from app.routers.auto_punch import _jobs_auth
from app.services import tax_service as svc

router = APIRouter()


def manager(user=Depends(active_user)):
    svc.need(user, svc.can_manage)
    return user


def viewer(user=Depends(active_user)):
    svc.need(user, svc.can_view)
    return user


@router.get("/tax/config")
def config(ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.view(ctx, me)


@router.put("/tax/config")
def save(b: dict, ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.save(ctx, me, b)


@router.delete("/tax/config")
def disconnect(ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.disconnect(ctx, me)


@router.post("/tax/config/test")
def test(ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.test(ctx, me)


@router.post("/tax/config/cert-url")
def cert_url(ctx=Depends(get_ctx), _=Depends(manager)):
    return svc.cert_url(ctx)


@router.post("/tax/managers/{uid}")
def managers(uid: str, b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.set_manager(ctx, me, uid, bool(b.get("on")))


@router.post("/tax/sync")
def sync(b: dict, ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.sync_now(ctx, me, bool(b.get("again")))


@router.get("/tax/board")
def board(year: int = 0, ctx=Depends(get_ctx), me=Depends(viewer)):
    return svc.board(ctx, me, year or None)


@router.get("/tax/invoices")
def invoices(year: int, month: int = 0, kind: str = "", q: str = "", page: int = 1, ctx=Depends(get_ctx), _=Depends(viewer)):
    return svc.invoices(ctx, year, month, kind, q, page)


@router.get("/tax/invoices/{iid}")
def invoice(iid: str, ctx=Depends(get_ctx), _=Depends(viewer)):
    return svc.invoice(ctx, iid)


@router.post("/tax/invoices/{iid}/print")
def print_url(iid: str, ctx=Depends(get_ctx), _=Depends(viewer)):
    return svc.print_url(ctx, iid)


@router.post("/jobs/hometax-tick")
def tick(request: Request, ctx=Depends(get_ctx)):
    _jobs_auth(ctx, request)
    return svc.tick(ctx)
