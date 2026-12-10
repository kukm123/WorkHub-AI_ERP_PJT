"""배포 형태·운영 모드: 개발용 로그인 차단, Firebase 로그인 교환, 운영 첫 기동(데모 없음), 설정 검증, Firestore 저장소로 앱 기동."""
import pytest
from fastapi.testclient import TestClient

from app.clock import Clock
from app.config import load_settings
from app.errors import unauthorized
from app.main import create_app
from app.repos.firestore import FirestoreRepository
from app.repos.memory import MemoryRepository
from conftest import make_settings
from fake_firestore import FakeFirestore

NOW = "2026-12-03T09:00:00+09:00"


def fake_verifier(token):
    if not token.startswith("ok:"):
        raise unauthorized("Google 로그인 확인에 실패했습니다.", "firebase_invalid")
    email = token[3:]
    return {"email": email, "name": email.split("@")[0], "uid": "fb-" + email}


def prod_app(repo=None):
    s = make_settings(dev_mode=False, auth_backend="firebase", deploy_profile="baas", firebase_project_id="demo-proj",
                      firebase_api_key="AIza-test", auth_secret="a-long-production-secret-123456")
    app = create_app(s, repo or MemoryRepository(), Clock(NOW))
    app.state.ctx.verify_firebase = fake_verifier
    return app


def test_prod_first_boot_has_rules_but_no_demo_people():
    app = prod_app()
    ctx = app.state.ctx
    assert ctx.repo.find("users") == [] and ctx.repo.find("punches") == [] and ctx.repo.find("projects") == []
    assert len(ctx.repo.find("regimes")) == 4 and ctx.repo.get("rules", "ot") and ctx.repo.get("rules", "leave")
    assert ctx.repo.get("holidays", "2026-12-25")["n"] == "성탄절" and ctx.repo.get("holidays", "2027-03-01")
    assert ctx.repo.find("orgs") == [] and ctx.repo.find("sites") == []


def test_prod_blocks_dev_login_and_uses_firebase():
    c = TestClient(prod_app())
    for path, body in (("/auth/dev-login", {"uid": "u_owner"}), ("/auth/dev-signup", {"email": "x@y.kr"})):
        assert c.post(path, json=body).status_code == 404
    assert c.get("/auth/dev-accounts").status_code == 404
    cfg = c.get("/auth/config").json()
    assert len(cfg.pop("app_version")) == 12                                                    # 화면 코드 버전(설치 앱 강제 업데이트)
    assert cfg.pop("stream_base") == "" and cfg == {"auth": "firebase", "dev": False, "profile": "baas", "geo_consent": True,
                   "firebase": {"apiKey": "AIza-test", "authDomain": "demo-proj.firebaseapp.com", "projectId": "demo-proj"}}
    assert c.post("/auth/firebase", json={"id_token": "bad"}).json()["error"]["code"] == "firebase_invalid"
    owner = c.post("/auth/firebase", json={"id_token": "ok:Owner@Company.kr"}).json()          # OWNER_EMAILS → 소유자
    assert owner["user"]["role"] == "owner" and owner["user"]["status"] == "active"
    h = {"Authorization": "Bearer " + owner["token"]}
    assert c.post("/auth/session", headers=h).json()["email"] == "owner@company.kr"
    assert c.get("/admin/settings", headers=h).status_code == 200                               # 빈 조직·사업장이어도 관리 화면 동작
    emp = c.post("/auth/firebase", json={"id_token": "ok:new.person@company.kr"}).json()        # 그 밖은 가입 신청(승인 대기)
    assert emp["user"]["status"] == "pending"
    again = c.post("/auth/firebase", json={"id_token": "ok:new.person@company.kr"}).json()
    assert again["user"]["id"] == emp["user"]["id"]                                            # 같은 이메일은 같은 사용자
    assert c.post("/dev/clock", headers=h, json={"now": NOW}).status_code == 404                # 개발용 시각 변경도 막힘


def test_app_version_follows_frontend_content(tmp_path):
    from app.services.auth_service import app_version
    (tmp_path / "js").mkdir(); (tmp_path / "tests").mkdir()
    (tmp_path / "js" / "a.js").write_text("v1"); (tmp_path / "tests" / "t.mjs").write_text("x")
    v1 = app_version(str(tmp_path), cache=False)
    (tmp_path / "tests" / "t.mjs").write_text("y")                       # 테스트 파일은 버전에 영향 없음
    assert app_version(str(tmp_path), cache=False) == v1
    (tmp_path / "js" / "a.js").write_text("v2")
    assert app_version(str(tmp_path), cache=False) != v1
    assert app_version(str(tmp_path)) == app_version(str(tmp_path))     # 운영: 한 번 계산 후 고정


def test_dev_mode_still_uses_dev_login(client):
    assert client.get("/auth/config").json()["auth"] == "dev"
    assert client.post("/auth/dev-login", json={"uid": "u_me"}).status_code == 200
    assert client.post("/auth/firebase", json={"id_token": "ok:a@b.kr"}).status_code == 404


def test_app_boots_on_firestore_and_survives_restart():
    db = FakeFirestore()
    c = TestClient(prod_app(FirestoreRepository(db)))
    tok = c.post("/auth/firebase", json={"id_token": "ok:owner@company.kr"}).json()["token"]
    r = c.post("/admin/orgs", headers={"Authorization": "Bearer " + tok}, json={"name": "개발본부", "kind": "본부"})
    assert r.status_code == 200, r.text
    c2 = TestClient(prod_app(FirestoreRepository(db)))                                         # 서버 재시작
    tok2 = c2.post("/auth/firebase", json={"id_token": "ok:owner@company.kr"}).json()
    assert tok2["user"]["role"] == "owner"
    assert [o["name"] for o in c2.app.state.ctx.repo.find("orgs")] == ["개발본부"]
    assert len(c2.app.state.ctx.repo.find("regimes")) == 4                                    # 재시작해도 기본값을 다시 넣지 않음


@pytest.mark.parametrize("env,msg", [
    ({"DEPLOY_PROFILE": "cloud"}, "DEPLOY_PROFILE"),
    ({"DEPLOY_PROFILE": "baas", "DEV_MODE": "0"}, "FIREBASE_PROJECT_ID"),
    ({"DEPLOY_PROFILE": "baas", "DEV_MODE": "0", "FIREBASE_PROJECT_ID": "p"}, "AUTH_SECRET"),
    ({"DEPLOY_PROFILE": "dev", "DEV_MODE": "0", "AUTH_SECRET": "x" * 40}, "개발용 로그인"),
])
def test_settings_validation(env, msg):
    with pytest.raises(RuntimeError, match=msg):
        load_settings(env, dotenv=False)


def test_profiles_defaults():
    s = load_settings({"DEPLOY_PROFILE": "baas", "DEV_MODE": "0", "FIREBASE_PROJECT_ID": "p", "AUTH_SECRET": "x" * 40}, dotenv=False)
    assert (s.data_backend, s.auth_backend) == ("firestore", "firebase")
    s = load_settings({"DEPLOY_PROFILE": "onprem", "DEV_MODE": "0", "FIREBASE_PROJECT_ID": "p", "AUTH_SECRET": "x" * 40}, dotenv=False)
    assert (s.data_backend, s.auth_backend) == ("json", "firebase")
    assert load_settings({"DEV_MODE": "1"}, dotenv=False).deploy_profile == "dev"


def test_prod_first_boot_no_500_on_any_screen():
    """운영 첫 기동(사업장·조직·직원 없음)에서 소유자가 여는 모든 조회 API가 서버 오류(500) 없이 응답한다."""
    app = prod_app()
    c = TestClient(app, raise_server_exceptions=False)
    tok = c.post("/auth/firebase", json={"id_token": "ok:owner@company.kr"}).json()["token"]
    h = {"Authorization": "Bearer " + tok}
    paths = sorted({r.path for r in app.routes if "GET" in getattr(r, "methods", set()) and "{" not in r.path and r.path not in ("/", "/openapi.json", "/docs", "/redoc", "/docs/oauth2-redirect")})
    bad = []
    for p in paths:
        for q in ("", "?date=2026-12-03", "?mon=2026-11-30"):
            r = c.get(p + q, headers=h)
            if r.status_code >= 500:
                bad.append((p + q, r.status_code, r.text[:120]))
    assert not bad, bad
    assert c.get("/attendance/day", headers=h).json()["site"] is None
    # 사업장이 없으면: 시간만 기록은 되고, GPS 판정은 사업장 등록 안내
    s3 = [{"lat": 37.5, "lng": 127.0, "acc": 10}] * 3
    ph = {**h, "X-App-Mode": "pwa", "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Mobile/15E148"}
    assert c.post("/attendance/geo-consent", headers=ph, json={"agree": True}).status_code == 200
    gps = c.post("/attendance/locate", headers=ph, json={"samples": s3})
    assert gps.status_code == 422 and gps.json()["error"]["code"] == "no_site", gps.text
    assert c.post("/attendance/punch", headers=h, json={"kind": "in", "samples": []}).status_code == 200


def test_admin_sets_real_name_on_approve_and_edit():
    """Google 계정 이름 대신 관리자가 본명을 적는다: 승인·인사정보 수정 시 이름 변경(감사 기록), 다시 로그인해도 유지."""
    app = prod_app()
    c = TestClient(app)
    own = c.post("/auth/firebase", json={"id_token": "ok:owner@company.kr"}).json()
    h = {"Authorization": "Bearer " + own["token"]}
    ctx = app.state.ctx
    with ctx.repo.atomic():
        ctx.repo.put("orgs", "o1", {"name": "경영본부", "kind": "본부", "parent": None, "regime": "R1", "pay": "comp", "head": None})
        ctx.repo.put("sites", "s1", {"name": "본사", "lat": 37.5, "lng": 127.0, "r": 300})
    hr = {"empNo": "26-001", "dept": "경영본부", "rank": "부장", "hire": "2024-01-01", "org": "o1", "site": "s1", "type": "정규직"}
    me = own["user"]["id"]
    assert c.put(f"/admin/users/{me}/hr", headers=h, json={"hr": hr, "name": "  "}).json()["error"]["code"] == "name_invalid"
    assert c.put(f"/admin/users/{me}/hr", headers=h, json={"hr": hr, "name": " 김 프랭크 "}).json()["name"] == "김 프랭크"
    assert c.put(f"/admin/users/{me}/hr", headers=h, json={"hr": hr}).json()["name"] == "김 프랭크"           # name 없으면 그대로
    emp = c.post("/auth/firebase", json={"id_token": "ok:jdoe@company.kr"}).json()["user"]
    assert emp["name"] == "jdoe"
    ok = c.post(f"/admin/users/{emp['id']}/approve", headers=h, json={"hr": {**hr, "empNo": "26-002"}, "name": "홍길동"}).json()
    assert ok["name"] == "홍길동" and ok["status"] == "active"
    assert c.post("/auth/firebase", json={"id_token": "ok:jdoe@company.kr"}).json()["user"]["name"] == "홍길동"   # 재로그인해도 유지
    logs = [a.get("what") for a in ctx.repo.find("audit")]
    assert "이름 변경" in logs


def test_cache_headers_api_no_store_static_revalidate():
    """API 응답은 어디에도 저장하지 않고(no-store), 화면 파일은 매번 확인(no-cache, ETag 로 304)."""
    from pathlib import Path
    s = make_settings(dev_mode=False, auth_backend="firebase", deploy_profile="baas", firebase_project_id="demo-proj",
                      firebase_api_key="AIza-test", auth_secret="a-long-production-secret-123456",
                      frontend_dir=str(Path(__file__).resolve().parents[2] / "frontend"))
    c = TestClient(create_app(s, MemoryRepository(), Clock(NOW)))
    assert c.get("/auth/config").headers["cache-control"] == "no-store"
    assert c.get("/health").headers["cache-control"] == "no-store"
    assert c.get("/attendance/day").headers["cache-control"] == "no-store"          # 401 오류 응답도
    r = c.get("/js/main.js")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-cache" and r.headers.get("etag")
    assert c.get("/js/main.js", headers={"If-None-Match": r.headers["etag"]}).status_code == 304


def test_stream_base_and_cors_for_our_origins_only():
    """v4.52: Firebase Hosting 이 SSE 를 모아 보내서 스트림은 Cloud Run 주소로 직접. 그 주소의 CORS 는 우리 화면 출처만."""
    from fastapi.testclient import TestClient
    from app.main import create_app
    from app.repos.memory import MemoryRepository
    from tests.conftest import make_settings
    s = make_settings(dev_mode=False, stream_base="https://run.example", cors_origins=("https://onoff-hy.web.app",))
    c = TestClient(create_app(s, MemoryRepository()))
    assert c.get("/auth/config").json()["stream_base"] == "https://run.example"
    pre = lambda o: c.options("/bot/stream", headers={"Origin": o, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"})
    assert pre("https://onoff-hy.web.app").headers.get("access-control-allow-origin") == "https://onoff-hy.web.app"
    assert "access-control-allow-origin" not in pre("https://evil.example").headers
    from app.config import load_settings
    st = load_settings({"DEPLOY_PROFILE": "baas", "DEV_MODE": "0", "FIREBASE_PROJECT_ID": "p", "AUTH_SECRET": "x" * 40, "CORS_ORIGINS": "https://a.web.app https://b.firebaseapp.com,http://bad", "STREAM_BASE": "https://r.run.app/"}, dotenv=False)
    assert st.cors_origins == ("https://a.web.app", "https://b.firebaseapp.com") and st.stream_base == "https://r.run.app"
