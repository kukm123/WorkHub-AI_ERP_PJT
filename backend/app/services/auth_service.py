"""개발용 로그인·가입 신청, 세션 조회, 개발용 시각 제어.
구현 시점: Phase 1
"""
from app.auth.bootstrap import ensure_user, public_user
from app.domain.regime import org_path
from app.services.settings_service import load_cfg
from app.errors import bad_request, not_found


def _dev_only(ctx):
    """개발용 로그인은 개발 모드 + AUTH_BACKEND=dev 에서만. 운영에서 남의 계정으로 들어가는 길을 막는다."""
    if not (ctx.settings.dev_mode and ctx.settings.auth_backend == "dev"):
        raise not_found()


def dev_accounts(ctx):
    _dev_only(ctx)
    return [{"id": u["id"], "name": u["name"], "email": u["email"], "status": u["status"], "role": u["role"]}
            for u in sorted(ctx.repo.find("users"), key=lambda x: x.get("requested_at", ""))]


def _pub(ctx, u):
    out = public_user(u)
    o = u["hr"].get("org")
    out["org_path"] = org_path(load_cfg(ctx.repo), o) if o else ""
    return out


def dev_login(ctx, uid):
    _dev_only(ctx)
    u = ctx.repo.get("users", uid)
    if not u:
        raise not_found("계정을 찾을 수 없습니다.")
    return {"token": ctx.auth.issue(u), "user": _pub(ctx, u)}


def dev_signup(ctx, email, name):
    _dev_only(ctx)
    email = (email or "").strip()
    if "@" not in email:
        raise bad_request("이메일 형식이 올바르지 않습니다.")
    u = ensure_user(ctx, email, name or "")
    return {"token": ctx.auth.issue(u), "user": _pub(ctx, u)}


def firebase_login(ctx, id_token: str):
    """Firebase ID 토큰 → 우리 사용자(없으면 가입 신청, OWNER_EMAILS 면 소유자) → 우리 세션 토큰."""
    if ctx.settings.auth_backend != "firebase" or not ctx.verify_firebase:
        raise not_found()
    info = ctx.verify_firebase(id_token or "")
    u = ensure_user(ctx, info["email"], info.get("name") or "", via="Google 로그인")
    return {"token": ctx.auth.issue(u), "user": _pub(ctx, u)}


_VER: dict = {}


def app_version(frontend_dir: str, cache: bool = True) -> str:
    """화면 코드 버전 = 프런트 파일 내용 해시(앞 12자). 설치 앱(PWA)이 이 값이 바뀌면 새 코드로 강제 업데이트한다.
    운영은 기동 후 파일이 바뀌지 않으므로 한 번만 계산한다(개발은 매번)."""
    if cache and frontend_dir in _VER:
        return _VER[frontend_dir]
    import hashlib
    from pathlib import Path
    root, h = Path(frontend_dir), hashlib.sha1()
    if root.is_dir():
        for p in sorted(x for x in root.rglob("*") if x.is_file() and "tests" not in x.relative_to(root).parts):
            h.update(p.relative_to(root).as_posix().encode()); h.update(p.read_bytes())
    v = _VER[frontend_dir] = h.hexdigest()[:12]
    return v


def client_config(ctx) -> dict:
    """화면이 로그인 방식·개발 기능 노출을 정할 때 쓰는 공개 설정(비밀값 없음)."""
    s = ctx.settings
    out = {"auth": s.auth_backend, "dev": bool(s.dev_mode), "profile": s.deploy_profile, "geo_consent": bool(s.geo_consent_required and not s.dev_mode),
           "app_version": app_version(s.frontend_dir, cache=not s.dev_mode), "stream_base": s.stream_base}
    if s.auth_backend == "firebase":
        out["firebase"] = {"apiKey": s.firebase_api_key, "authDomain": s.firebase_auth_domain or f"{s.firebase_project_id}.firebaseapp.com", "projectId": s.firebase_project_id}
    return out
