"""웹 푸시(Web Push) 보내기 — 외부 라이브러리 없이 cryptography + httpx 로 구현(RFC 8291 aes128gcm, RFC 8292 VAPID).
- VAPID 키쌍은 처음 필요할 때 만들어 저장소(config/vapid)에 AUTH_SECRET 기반으로 암호화해 둔다(키를 코드·환경변수에 두지 않음).
- 구독(push_subs/{uid}_{해시}): 브라우저가 준 endpoint·p256dh·auth. 404·410 응답이면 만료된 구독으로 보고 지운다.
- 알림 내용(제목·본문·열 주소)만 보낸다. 위치·근태 기록은 싣지 않는다.
구현 시점: v4.43 (자동 출퇴근 A안 알림)
"""
import base64
import hashlib
import hmac
import json
import os
import time
from urllib.parse import urlparse

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.agent import hub

CONF, VAPID_ID, SUBS = "config", "vapid", "push_subs"


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _pub_bytes(key) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def vapid(ctx):
    """(개인키, 공개키 b64url). 없으면 만들어 저장."""
    d = ctx.repo.get(CONF, VAPID_ID)
    pem = hub.decrypt_key(ctx.settings.auth_secret, d["enc"]) if d else None
    if not pem:
        key = ec.generate_private_key(ec.SECP256R1())
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
        ctx.repo.put(CONF, VAPID_ID, {"id": VAPID_ID, "enc": hub.encrypt_key(ctx.settings.auth_secret, pem), "pub": b64u(_pub_bytes(key))})
    key = serialization.load_pem_private_key(pem.encode(), None)
    return key, b64u(_pub_bytes(key))


def _hkdf(salt: bytes, ikm: bytes, info: bytes, n: int) -> bytes:
    prk = hmac.new(salt, ikm, hashlib.sha256).digest()
    return hmac.new(prk, info + b"\x01", hashlib.sha256).digest()[:n]


def encrypt(p256dh: str, auth: str, payload: bytes, salt: bytes | None = None, as_key=None) -> bytes:
    """RFC 8291 aes128gcm 본문(헤더 + 암호문)."""
    ua_pub = unb64u(p256dh)
    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub)
    as_key = as_key or ec.generate_private_key(ec.SECP256R1())
    as_pub = _pub_bytes(as_key)
    secret = as_key.exchange(ec.ECDH(), ua_key)
    ikm = _hkdf(unb64u(auth), secret, b"WebPush: info\x00" + ua_pub + as_pub, 32)
    salt = salt or os.urandom(16)
    cek = _hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    body = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    return salt + (4096).to_bytes(4, "big") + bytes([len(as_pub)]) + as_pub + body


def _jwt(key, aud: str, sub: str) -> str:
    head = b64u(json.dumps({"typ": "JWT", "alg": "ES256"}, separators=(",", ":")).encode())
    claims = b64u(json.dumps({"aud": aud, "exp": int(time.time()) + 12 * 3600, "sub": sub}, separators=(",", ":")).encode())
    der = key.sign(f"{head}.{claims}".encode(), ec.ECDSA(hashes.SHA256()))
    r, s = decode_dss_signature(der)
    return f"{head}.{claims}.{b64u(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


def subscribe(ctx, user, sub: dict) -> dict:
    ep = str(sub.get("endpoint") or "")
    keys = sub.get("keys") or {}
    if not ep.startswith("https://") or not keys.get("p256dh") or not keys.get("auth") or len(ep) > 1000:
        raise ValueError("알림 구독 정보가 올바르지 않습니다.")
    sid = f"{user['id']}_{hashlib.sha256(ep.encode()).hexdigest()[:16]}"
    ctx.repo.put(SUBS, sid, {"id": sid, "uid": user["id"], "endpoint": ep, "p256dh": keys["p256dh"], "auth": keys["auth"],
                             "at": ctx.clock.now().isoformat(timespec="seconds")})
    return {"ok": True, "id": sid}


def unsubscribe(ctx, user, endpoint: str | None = None) -> int:
    n = 0
    for s in ctx.repo.find(SUBS, where={"uid": user["id"]}):
        if endpoint is None or s["endpoint"] == endpoint:
            ctx.repo.delete(SUBS, s["id"])
            n += 1
    return n


def subs_of(ctx, uid) -> list:
    return ctx.repo.find(SUBS, where={"uid": uid})


def send(ctx, uid: str, msg: dict, transport=None) -> int:
    """사용자의 모든 기기에 알림. 보낸 기기 수. 테스트는 ctx.push_sender(uid, msg) 로 바꿔 끼운다."""
    fake = getattr(ctx, "push_sender", None)
    if fake:
        return fake(uid, msg)
    subs = subs_of(ctx, uid)
    if not subs:
        return 0
    key, pub = vapid(ctx)
    data = json.dumps(msg, ensure_ascii=False).encode()
    sent = 0
    with httpx.Client(timeout=10, transport=transport) as http:
        for s in subs:
            u = urlparse(s["endpoint"])
            headers = {"TTL": "900", "Urgency": "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
                       "Authorization": f"vapid t={_jwt(key, f'{u.scheme}://{u.netloc}', ctx.settings.push_subject)}, k={pub}"}
            if msg.get("tag"):
                headers["Topic"] = re_topic(msg["tag"])
            try:
                r = http.post(s["endpoint"], content=encrypt(s["p256dh"], s["auth"], data), headers=headers)
            except httpx.HTTPError:
                continue
            if r.status_code in (404, 410):
                ctx.repo.delete(SUBS, s["id"])          # 만료된 구독
            elif r.status_code < 300:
                sent += 1
    return sent


def re_topic(tag: str) -> str:
    """Topic 헤더: URL-safe base64 문자 32자 이내."""
    return "".join(ch for ch in tag if ch.isalnum() or ch in "-_")[:32] or "workhub"
