"""자동 출퇴근 A안(v4.43, 개발 계획서 4.9): 설정 명령 해석·검증, 구간·위치 판정(사업장/거래처 → 직출근/그 밖), 취소, 알림 tick, 웹 푸시 암호화, my AI 제안."""
import json

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app import push
from app.domain import auto_punch as ap

HQ = (37.5348, 126.9023)          # 본사(s1, 300m)
CLIENT = (37.5219, 126.9245)      # 한빛유통 본사(c2, 200m)
FAR = (37.0, 127.0)
S = lambda p: [{"lat": p[0], "lng": p[1], "acc": 10}] * 3


# ---------- 도메인 ----------
def test_parse_and_resolve_personal_absolute_time():
    assert ap.parse("켜기 출근=08:30~/10") == ("me", {"on": True, "in": {"from": "08:30", "to": "0", "every": 10}})
    assert ap.parse("퇴근=-30~+30/10 거래처제외 알림만")[1] == {"out": {"from": "-30", "to": "+30", "every": 10}, "client": False, "record": False}
    assert ap.parse("회사 출근=-40~0/10")[0] == "company"
    assert ap.parse("") == ("me", {})
    for bad in ("출근=25:00~/5", "아무말", "출근=8시~/5"):
        with pytest.raises(ValueError):
            ap.parse(bad)
    eff = ap.merge({}, ap.apply({}, ap.parse("켜기 출근=08:30~/10")[1]))
    assert ap.windows(eff, "09:00", "18:00") == {"in": (510, 540, 10), "out": (1050, 1110, 10)}   # 08:30~09:00 / 17:30~18:30(기본)
    assert ap.describe(eff, "09:00", "18:00")[1] == "출근 확인: 08:30~09:00 · 10분마다"


def test_validate_ranges():
    for args, msg in (("출근=-30~0/7", "5~30분"), ("출근=09:10~/5", "늦어야"), ("퇴근=-200~0/10", "최대"), ("출근=-100~+100/10", "최대 3시간")):
        eff = ap.merge({}, ap.apply({}, ap.parse(args)[1]))
        with pytest.raises(ValueError, match=msg):
            ap.validate(eff, "09:00", "18:00")
    pts = ap.notify_points(ap.merge({}, None), "09:00", "18:00")
    assert [(k, ap.min_hm(m)) for k, m, _ in pts] == [("in_start", "08:30"), ("in_last", "08:55"), ("out_start", "18:00"), ("out_end", "18:30")]


# ---------- 설정 API ----------
def test_settings_view_set_and_company_scope(client, auth):
    me, fm = auth("u_me"), auth("u_fm")
    v = client.get("/attendance/auto", headers=me).json()
    assert v["effective"]["on"] is False and v["today"]["in"] == {"from": "09:30", "to": "10:00", "every": 5}    # 시차 10:00 기준 기본값
    assert any(e["cmd"] == "출근=08:30~/10" for e in v["examples"])
    r = client.put("/attendance/auto", json={"args": "켜기 출근=08:30~/10"}, headers=me).json()
    assert r["saved"] and r["today"]["in"] == {"from": "08:30", "to": "10:00", "every": 10} and "켜짐" in r["after"][0]
    assert client.put("/attendance/auto", json={"args": "출근=-30~0/7"}, headers=me).status_code == 400
    assert client.put("/attendance/auto", json={"args": "회사 출근=-40~0/10"}, headers=me).status_code == 400      # 직원은 회사 기본값 불가
    assert client.put("/attendance/auto", json={"args": "회사 출근=-40~0/10"}, headers=fm).json()["saved"]
    assert client.get("/attendance/auto", headers=auth("u_owner")).json()["today"]["in"] == {"from": "08:20", "to": "09:00", "every": 10}
    assert client.get("/attendance/auto", headers=me).json()["today"]["in"]["from"] == "08:30"                  # 개인 설정이 우선


# ---------- 자동 기록 ----------
def _on(client, h, args="켜기"):
    assert client.put("/attendance/auto", json={"args": args}, headers=h).status_code == 200


def test_auto_punch_site_client_outside_and_window(client, auth, ctx):
    me = auth("u_me")
    r = client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(HQ)}, headers=me)
    assert r.status_code == 422 and r.json()["error"]["code"] == "auto_off"                          # 꺼져 있음
    _on(client, me)
    r = client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(HQ)}, headers=me)       # 09:00 = 구간(09:30~10:00) 밖
    assert r.status_code == 422 and r.json()["error"]["code"] == "auto_window"
    ctx.clock.set("2026-11-27T09:40:00+09:00")
    r = client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(FAR)}, headers=me)
    assert r.status_code == 422 and r.json()["error"]["code"] == "auto_outside" and "직접 기록" in r.json()["error"]["message"]
    r = client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(HQ)}, headers=me)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["kind"] == "in" and j["auto"] == "A" and j["place"] == "본사"
    assert any(p.get("auto") == "A" for p in client.get("/attendance/day", headers=me).json()["punches"])     # 근태 화면에 자동 표시
    # 취소(사용자가 취소할 때까지 유지)
    assert client.post(f"/attendance/punches/{j['id']}/cancel-auto", headers=auth("u_jh")).status_code == 404
    assert client.post(f"/attendance/punches/{j['id']}/cancel-auto", headers=me).json()["ok"]
    day = client.get("/attendance/day", headers=me).json()
    assert [p["status"] for p in day["punches"]] == ["취소"] and not day["open"]                      # 기록은 남고(감사) 산정에서 빠짐
    assert client.post(f"/attendance/punches/{j['id']}/cancel-auto", headers=me).json()["error"]["code"] == "already_cancelled"
    # 거래처 → 직출근(거래처 이름), 거래처제외면 그 밖과 같음
    j = client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(CLIENT)}, headers=me).json()
    assert j["kind"] == "dirIn" and j["client"] == "한빛유통 본사" and j["status"] == "확인대기" and j["auto"] == "A"
    client.post(f"/attendance/punches/{j['id']}/cancel-auto", headers=me)
    _on(client, me, "거래처제외")
    assert client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(CLIENT)}, headers=me).json()["error"]["code"] == "auto_outside"
    _on(client, me, "알림만")
    assert client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(HQ)}, headers=me).json()["error"]["code"] == "auto_notify_only"


def test_cancel_rules(client, auth, ctx):
    me = auth("u_me")
    _on(client, me, "켜기 퇴근=-30~+30/10")
    ctx.clock.set("2026-11-27T09:45:00+09:00")
    pin = client.post("/attendance/auto-punch", json={"kind": "in", "samples": S(HQ)}, headers=me).json()
    ctx.clock.set("2026-11-27T19:10:00+09:00")
    pout = client.post("/attendance/auto-punch", json={"kind": "out", "samples": S(HQ)}, headers=me).json()
    assert pout["kind"] == "out" and pout["auto"] == "A"
    assert client.post(f"/attendance/punches/{pin['id']}/cancel-auto", headers=me).json()["error"]["code"] == "has_later"   # 퇴근부터
    assert client.post(f"/attendance/punches/{pout['id']}/cancel-auto", headers=me).json()["ok"]
    assert client.post(f"/attendance/punches/{pin['id']}/cancel-auto", headers=me).json()["ok"]
    manual = client.post("/attendance/punch", json={"kind": "in", "samples": S(HQ)}, headers=me).json()
    assert client.post(f"/attendance/punches/{manual['id']}/cancel-auto", headers=me).json()["error"]["code"] == "not_auto"


# ---------- 알림 tick ----------
def test_tick_sends_once_at_notify_points(client, auth, ctx):
    me = auth("u_me")
    sent = []
    ctx.push_sender = lambda uid, msg: sent.append((uid, msg)) or 1
    assert client.post("/jobs/auto-punch-tick").json() == {"checked": 0, "sent": 0}              # 아무도 안 켬
    _on(client, me)
    ctx.repo.put("push_subs", "u_me_x", {"id": "u_me_x", "uid": "u_me", "endpoint": "https://push.example/x", "p256dh": "k", "auth": "a"})
    ctx.clock.set("2026-11-27T09:31:00+09:00")
    assert client.post("/jobs/auto-punch-tick").json() == {"checked": 1, "sent": 1}
    assert sent[0][1]["url"] == "./?auto=in" and "출근" in sent[0][1]["title"]
    assert client.post("/jobs/auto-punch-tick").json()["sent"] == 0                             # 같은 알림은 하루 한 번
    ctx.clock.set("2026-11-27T09:56:00+09:00")
    client.post("/attendance/punch", json={"kind": "in", "samples": S(HQ)}, headers=me)
    assert client.post("/jobs/auto-punch-tick").json()["sent"] == 0                             # 이미 출근 → 마지막 알림 생략
    ctx.clock.set("2026-11-27T19:00:00+09:00")
    assert client.post("/jobs/auto-punch-tick").json()["sent"] == 1 and sent[-1][1]["url"] == "./?auto=out"
    ctx.clock.set("2026-11-27T19:30:00+09:00")
    assert client.post("/jobs/auto-punch-tick").json()["sent"] == 1 and sent[-1][1]["url"] == "./?page=att"   # 구간 끝: 수동으로
    ctx.clock.set("2026-11-28T09:31:00+09:00")                                                  # 토요일
    assert client.post("/jobs/auto-punch-tick").json()["checked"] == 0


def test_jobs_endpoint_needs_oidc_outside_dev(client, ctx):
    import dataclasses
    ctx.settings = dataclasses.replace(ctx.settings, dev_mode=False)
    assert client.post("/jobs/auto-punch-tick").status_code == 403
    assert client.post("/jobs/auto-punch-tick", headers={"Authorization": "Bearer junk"}).status_code == 403


# ---------- 웹 푸시 ----------
def _decrypt(ua_key, auth: bytes, body: bytes) -> bytes:
    """RFC 8291 복호화(받는 쪽) — 보내기 구현 검증용."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    salt, idlen = body[:16], body[20]
    as_pub = body[21:21 + idlen]
    ua_pub = ua_key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    secret = ua_key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_pub))
    ikm = push._hkdf(auth, secret, b"WebPush: info\x00" + ua_pub + as_pub, 32)
    cek = push._hkdf(salt, ikm, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = push._hkdf(salt, ikm, b"Content-Encoding: nonce\x00", 12)
    pt = AESGCM(cek).decrypt(nonce, body[21 + idlen:], None)
    assert pt.endswith(b"\x02")
    return pt[:-1]


def test_push_subscribe_send_encrypts_and_drops_expired(client, auth, ctx):
    import os

    import httpx
    me = auth("u_me")
    key = client.get("/push/key", headers=me).json()["key"]
    assert len(push.unb64u(key)) == 65 and client.get("/push/key", headers=me).json()["key"] == key       # 한 번 만들어 재사용
    assert "BEGIN" not in json.dumps(ctx.repo.get("config", "vapid"))                                       # 개인키는 암호화 저장
    ua = ec.generate_private_key(ec.SECP256R1())
    ua_pub = ua.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    auth_secret = os.urandom(16)
    for ep in ("https://push.example/live", "https://push.example/gone"):
        assert client.post("/push/subscribe", json={"endpoint": ep, "keys": {"p256dh": push.b64u(ua_pub), "auth": push.b64u(auth_secret)}}, headers=me).json()["ok"]
    assert client.post("/push/subscribe", json={"endpoint": "http://x", "keys": {}}, headers=me).status_code == 400
    got = []

    def handler(req):
        got.append(req)
        return httpx.Response(410 if req.url.path.endswith("gone") else 201)
    n = push.send(ctx, "u_me", {"title": "출근 확인 시간입니다", "url": "./?auto=in", "tag": "auto-in"}, transport=httpx.MockTransport(handler))
    assert n == 1 and len(got) == 2
    r = got[0]
    assert r.headers["content-encoding"] == "aes128gcm" and r.headers["authorization"].startswith("vapid t=") and f"k={key}" in r.headers["authorization"]
    assert json.loads(_decrypt(ua, auth_secret, r.content))["title"] == "출근 확인 시간입니다"
    assert [s["endpoint"] for s in push.subs_of(ctx, "u_me")] == ["https://push.example/live"]              # 410 구독은 지움
    assert client.delete("/push/subscribe", headers=me).json()["removed"] == 1


# ---------- my AI 제안 ----------
def test_bot_proposal_gets_before_after_and_rejects_bad_args(ctx, auth, client):
    from app.services import bot_service
    me_user = {**ctx.repo.get("users", "u_me"), "id": "u_me"}
    p, bad = bot_service._enrich(ctx, me_user, {"command": "/자동출퇴근", "args": "켜기 출근=08:30~/10", "summary": "자동 출퇴근 켜기"})
    assert bad is None and p["detail"]["after"][1] == "출근 확인: 08:30~10:00 · 10분마다" and p["detail"]["before"][0].startswith("자동 출퇴근: 꺼짐")
    assert client.get("/attendance/auto", headers=auth("u_me")).json()["effective"]["on"] is False           # 제안만으로는 저장 안 됨
    p, bad = bot_service._enrich(ctx, me_user, {"command": "/자동출퇴근", "args": "출근=-30~0/7", "summary": "x"})
    assert p is None and "5~30분" in bad
    from app.agent import guard
    assert guard.clean_proposal({"name": "propose_command", "input": {"command": "/자동출퇴근", "args": "켜기 출근=08:30~/10 퇴근=-30~+30/10", "summary": "s"}})
