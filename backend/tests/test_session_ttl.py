"""로그인 유지(v4.47): 한 번 로그인하면 90일 유지, 지나면 token_expired(다시 로그인). 쓰는 동안 늘어나지 않는다."""
import base64
import json
import time

from app.auth.dev_auth import DevAuth
from app.config import load_settings


def _exp(token):
    body = token.split(".")[0]
    return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))["exp"]


def test_login_token_lasts_90_days(client):
    r = client.post("/auth/dev-login", json={"uid": "u_me"}).json()
    left = _exp(r["token"]) - time.time()
    assert 89.9 * 86400 < left <= 90 * 86400
    h = {"Authorization": "Bearer " + r["token"]}
    assert client.post("/auth/session", headers=h).status_code == 200
    assert "token" not in client.post("/auth/session", headers=h).json()          # 세션 확인으로 기간이 늘어나지 않음


def test_expired_token_asks_relogin(client, monkeypatch):
    tok = client.post("/auth/dev-login", json={"uid": "u_me"}).json()["token"]
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + 90 * 86400 + 5)
    r = client.post("/auth/session", headers={"Authorization": "Bearer " + tok})
    assert r.status_code == 401 and r.json()["error"]["code"] == "token_expired" and "다시 로그인" in r.json()["error"]["message"]


def test_session_days_env():
    assert load_settings({"DEV_MODE": "1", "SESSION_DAYS": "30"}, dotenv=False).session_days == 30
    assert load_settings({"DEV_MODE": "1"}, dotenv=False).session_days == 90
    a = DevAuth("x" * 32, 30 * 86400)
    assert abs(_exp(a.issue({"id": "u"})) - time.time() - 30 * 86400) < 5
