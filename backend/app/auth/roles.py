"""역할·권한 판정. 정본은 users 저장소의 role/status (토큰의 클레임이 아님).
화면의 버튼 숨김은 편의일 뿐, 실제 차단은 여기서 한다.
출처: CAN/canDo/isAdm 234~237행
구현 시점: Phase 1
"""
from fastapi import Depends, Request

from app.errors import forbidden, unauthorized

# 전사 관리자(admin)·소유자는 전체, 조직 관리자(org_admin)는 지정된 본부·팀·파트(하위 포함) 소속 직원만 다룬다.
CAN = {"approve": ("admin", "owner", "org_admin"), "hr": ("admin", "owner"), "grant": ("owner",), "settings": ("owner",)}


def can(user: dict, action: str) -> bool:
    return user["status"] == "active" and user["role"] in CAN[action]


def get_ctx(request: Request):
    return request.app.state.ctx


def get_token(request: Request) -> str:
    h = request.headers.get("authorization", "")
    if not h.lower().startswith("bearer ") or len(h) < 10:
        raise unauthorized()
    return h[7:].strip()


def current_user(ctx=Depends(get_ctx), token: str = Depends(get_token)) -> dict:
    """로그인한 사용자(승인 상태 무관). 승인 대기·반려 사용자는 /auth/session 만 쓸 수 있다."""
    ident = ctx.auth.verify(token)
    user = ctx.repo.get("users", ident.uid) if ident.uid else None
    if not user or user.get("tv", 0) != ident.tv:
        raise unauthorized("세션이 무효화되었습니다. 다시 로그인하세요.", "token_revoked")
    return user


def active_user(user: dict = Depends(current_user)) -> dict:
    if user["status"] != "active":
        raise forbidden("승인된 계정만 사용할 수 있습니다.", "not_active")
    return user


def require_role(*roles: str):
    def dep(user: dict = Depends(active_user)) -> dict:
        if user["role"] not in roles:
            raise forbidden()
        return user
    return dep


admin_or_owner = require_role("admin", "owner")
owner_only = require_role("owner")
manager = require_role("admin", "owner", "org_admin")      # 전사 + 조직 관리자(조직 관리자는 서비스에서 담당 직원으로 제한)


def scope_uids(ctx, user: dict):
    """조직 관리자가 다룰 수 있는 직원 id 집합(지정 조직과 그 하위 조직 소속). 전사 관리자·소유자는 None(제한 없음)."""
    if user.get("role") != "org_admin":
        return None
    from app.domain.regime import chain
    from app.services.settings_service import load_cfg
    cfg, mine = load_cfg(ctx.repo), set(user.get("scope") or [])
    return {u["id"] for u in ctx.repo.find("users") if any(o["id"] in mine for o in chain(cfg, (u.get("hr") or {}).get("org")))}


def guard_uid(ctx, user: dict, uid: str) -> None:
    s = scope_uids(ctx, user)
    if s is not None and uid not in s:
        raise forbidden("담당 조직 소속 직원이 아닙니다.", "out_of_scope")
