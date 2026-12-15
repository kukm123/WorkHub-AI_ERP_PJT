"""설정: 사업장·조직·근로제도·초과 규칙·공휴일. 조회는 관리자·소유자, 변경은 소유자(공휴일은 관리자도).
구현 시점: Phase 2~3
"""
from fastapi import APIRouter, Depends

from app.auth.roles import admin_or_owner, get_ctx, manager, owner_only
from app.services import settings_service as svc

router = APIRouter(prefix="/admin")


@router.get("/settings")
def settings(ctx=Depends(get_ctx), _=Depends(manager)):
    return svc.all_settings(ctx)


@router.post("/sites")
def create_site(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.create_site(ctx, me, b)


@router.patch("/sites/{sid}")
def update_site(sid: str, b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.update_site(ctx, me, sid, b)


@router.delete("/sites/{sid}")
def delete_site(sid: str, ctx=Depends(get_ctx), me=Depends(owner_only)):
    svc.delete_site(ctx, me, sid)
    return {"ok": True}


@router.post("/orgs")
def create_org(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.create_org(ctx, me, b)


@router.delete("/orgs/{oid}")
def delete_org(oid: str, ctx=Depends(get_ctx), me=Depends(owner_only)):
    svc.delete_org(ctx, me, oid)
    return {"ok": True}


@router.post("/clients")
def create_client(b: dict, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return svc.create_client(ctx, me, b)


@router.patch("/clients/{cid}")
def update_client(cid: str, b: dict, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return svc.update_client(ctx, me, cid, b)


@router.delete("/clients/{cid}")
def delete_client(cid: str, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    svc.delete_client(ctx, me, cid)
    return {"ok": True}


@router.patch("/orgs/{oid}")
def update_org(oid: str, b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.update_org(ctx, me, oid, b)


@router.patch("/regimes/{rid}")
def update_regime(rid: str, b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.update_regime(ctx, me, rid, b)


@router.put("/rules")
def update_rules(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    return svc.update_rules(ctx, me, b)


@router.put("/labor")
def update_labor(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    """PJT 인건비 기준(직급 등급별 기준 월 투입금) — 소유자만."""
    return svc.update_labor(ctx, me, b)


@router.put("/pjt-kinds")
def update_pjt_kinds(b: dict, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    """PJT 구분 목록(제안·CRM·구축·유지보수·생산 등) — 관리자(v4.56)."""
    return svc.update_pjt_kinds(ctx, me, b)


@router.put("/ranks")
def update_ranks(b: dict, ctx=Depends(get_ctx), me=Depends(owner_only)):
    """회사 기준 직급 목록. 직원 인사정보의 직급은 이 목록에서만 고른다."""
    return svc.update_ranks(ctx, me, b)


@router.post("/holidays")
def add_holiday(b: dict, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return svc.add_holiday(ctx, me, b.get("d"), b.get("n"))


@router.delete("/holidays/{d}")
def delete_holiday(d: str, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    svc.delete_holiday(ctx, me, d)
    return {"ok": True}
