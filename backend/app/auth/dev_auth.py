"""개발용 로그인: 서명된 토큰(HMAC-SHA256) 발급·검증. DEV_MODE=1 에서만 기동된다.
토큰 = base64url(JSON{uid,tv,exp}) + "." + 서명. tv(토큰 버전)가 사용자 문서와 다르면 폐기된 토큰.
구현 시점: Phase 0
"""
import base64
import hashlib
import hmac
import json
import time

from app.auth.base import Identity
from app.errors import unauthorized


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class DevAuth:
    def __init__(self, secret: str, ttl_sec: int = 90 * 86400):      # 로그인 유지 90일(고정: 쓰는 동안 늘어나지 않음 → 90일 뒤 다시 로그인)
        self.key = secret.encode()
        self.ttl = ttl_sec

    def issue(self, user: dict) -> str:
        body = _b64(json.dumps({"uid": user["id"], "tv": user.get("tv", 0), "exp": int(time.time()) + self.ttl}).encode())
        sig = _b64(hmac.new(self.key, body.encode(), hashlib.sha256).digest())
        return f"{body}.{sig}"

    def verify(self, token: str) -> Identity:
        try:
            body, sig = token.split(".")
            good = _b64(hmac.new(self.key, body.encode(), hashlib.sha256).digest())
            if not hmac.compare_digest(sig, good):
                raise ValueError
            d = json.loads(_unb64(body))
            if d["exp"] < time.time():
                raise unauthorized("로그인 유지 기간이 끝났습니다. 다시 로그인해 주세요.", "token_expired")
            return Identity(uid=d["uid"], email=None, tv=d.get("tv", 0))
        except Exception as e:
            if hasattr(e, "status"):
                raise
            raise unauthorized("유효하지 않은 토큰입니다.", "invalid_token")
