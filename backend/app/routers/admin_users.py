"""가입 관리·인사정보·정지·관리자 지정. (관리자 지정은 소유자만: 전사 관리자 / 조직 관리자)
구현 시점: Phase 1
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.roles import admin_or_owner, get_ctx, manager, owner_only
from app.services import user_admin_service as svc

router = APIRouter(prefix="/admin/users")


class HrBody(BaseModel):
    hr: dict = {}
    name: str | None = None       # 표시 이름(실명). 비우면(None) 그대로


class CreateBody(BaseModel):
    name: str = ""
    email: str = ""
    hr: dict = {}


class RejectBody(BaseModel):
    reason: str = ""


class OnBody(BaseModel):
    on: bool = True
    level: str = "admin"          # admin(전사) | org(조직)
    orgs: list[str] = []          # level=org 일 때 담당 조직 id


@router.get("")
def list_users(status: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    return svc.list_users(ctx, status, me)


@router.post("")
def create(b: CreateBody, ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    return svc.create_user(ctx, admin, b.name, b.email, b.hr)


@router.post("/{uid}/approve")
def approve(uid: str, b: HrBody, ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    return svc.approve(ctx, admin, uid, b.hr, b.name)


@router.post("/{uid}/reject")
def reject(uid: str, b: RejectBody, ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    return svc.reject(ctx, admin, uid, b.reason)


@router.put("/{uid}/hr")
def update_hr(uid: str, b: HrBody, ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    return svc.update_hr(ctx, admin, uid, b.hr, b.name)


@router.post("/{uid}/suspend")
def suspend(uid: str, b: OnBody, ctx=Depends(get_ctx), admin=Depends(admin_or_owner)):
    return svc.suspend(ctx, admin, uid, b.on)


@router.post("/{uid}/admin")
def grant(uid: str, b: OnBody, ctx=Depends(get_ctx), owner=Depends(owner_only)):
    return svc.grant_admin(ctx, owner, uid, b.on, b.level, b.orgs)
