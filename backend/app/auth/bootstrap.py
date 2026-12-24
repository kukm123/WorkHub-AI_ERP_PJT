"""최초 로그인 처리: 신규 이메일은 pending 으로 생성, OWNER_EMAILS 에 있으면 owner(active)로 부트스트랩.
구현 시점: Phase 1
"""
from app.audit import record


def ensure_user(ctx, email: str, name: str, via: str = "Google 로그인(개발용)") -> dict:
    email = email.strip().lower()
    found = ctx.repo.find("users", {"email": email})
    if found:
        return found[0]
    is_owner = email in ctx.settings.owner_emails
    u = ctx.repo.put("users", ctx.repo.new_id("users", email=email), {
        "name": name.strip() or email.split("@")[0], "email": email,
        "status": "active" if is_owner else "pending", "role": "owner" if is_owner else "member",
        "hr": {}, "requested_at": ctx.clock.now().isoformat(), "tv": 0,
    })
    record(ctx, None, "소유자 부트스트랩" if is_owner else "가입 신청", u, via)
    return u


def public_user(u: dict, include_hr: bool = True) -> dict:
    out = {k: u.get(k) for k in ("id", "name", "email", "status", "role", "reason", "requested_at", "approved_by", "scope", "geo_consent", "ai_share", "tax_manager")}
    if include_hr:
        out["hr"] = u.get("hr", {})
    return out
