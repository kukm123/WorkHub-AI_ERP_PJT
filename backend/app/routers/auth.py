"""인증: 개발용 계정 목록·로그인·가입 신청, 세션 조회, 개발용 시각 제어. (DEV_MODE 전용 항목 포함)
구현 시점: Phase 1
"""
from datetime import datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.bootstrap import public_user
from app.auth.roles import current_user, get_ctx
from app.domain.regime import org_path
from app.errors import bad_request, not_found
from app.services.settings_service import load_cfg
from app.services import auth_service

router = APIRouter()


class LoginBody(BaseModel):
    uid: str


class SignupBody(BaseModel):
    email: str
    name: str = ""


class FirebaseBody(BaseModel):
    id_token: str


class ClockBody(BaseModel):
    now: str | None = None  # ISO 시각, None 이면 실시간으로 복귀


@router.get("/auth/dev-accounts")
def dev_accounts(ctx=Depends(get_ctx)):
    return auth_service.dev_accounts(ctx)


@router.post("/auth/dev-login")
def dev_login(b: LoginBody, ctx=Depends(get_ctx)):
    return auth_service.dev_login(ctx, b.uid)


@router.post("/auth/dev-signup")
def dev_signup(b: SignupBody, ctx=Depends(get_ctx)):
    return auth_service.dev_signup(ctx, b.email, b.name)


@router.get("/auth/config")
def config(ctx=Depends(get_ctx)):
    """공개 설정: 로그인 방식(dev/firebase)과 Firebase 웹 설정, 개발 모드 여부(시연 위치·개발 도구 노출)."""
    return auth_service.client_config(ctx)


@router.post("/auth/firebase")
def firebase_login(b: FirebaseBody, ctx=Depends(get_ctx)):
    return auth_service.firebase_login(ctx, b.id_token)


@router.post("/auth/session")
def session(user=Depends(current_user), ctx=Depends(get_ctx)):
    out = public_user(user)
    o = user["hr"].get("org")
    out["org_path"] = org_path(load_cfg(ctx.repo), o) if o else ""
    return out


@router.get("/dev/clock")
def get_clock(ctx=Depends(get_ctx)):
    return {"now": ctx.clock.now().isoformat(), "fixed": ctx.clock.is_fixed}


@router.post("/dev/clock")
def set_clock(b: ClockBody, ctx=Depends(get_ctx), user=Depends(current_user)):
    if not ctx.settings.dev_mode:
        raise not_found()
    if b.now:
        try:
            datetime.fromisoformat(b.now)
        except ValueError:
            raise bad_request("시각 형식이 올바르지 않습니다.")
    ctx.clock.set(b.now)
    return {"now": ctx.clock.now().isoformat(), "fixed": ctx.clock.is_fixed}
