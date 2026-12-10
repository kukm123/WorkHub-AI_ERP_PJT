"""근태 API: 일·주 조회, 관리자 확인 큐(의심 태그 노출), 초과근무 신청·승인, 멱등키, 설정 변경."""
from tests.conftest import BUSAN, HQ


def test_day_view_fields(client, auth):
    d = client.get("/attendance/day", headers=auth("u_me")).json()
    assert d["regime"]["name"] == "시차 근무" and d["regime_source"] == "백엔드파트 설정"
    assert d["gated"] is True and d["pay_mode"] == "comp" and d["site"]["r"] == 300
    assert d["open"] is None and d["server_now"].startswith("2026-11-27T09:00")


def test_week_view_and_validation(client, auth):
    h = auth("u_me")
    w = client.get("/attendance/week", params={"mon": "2026-11-16"}, headers=h).json()
    assert w["worked"] == 2850 and w["ot_min"] == 450 and w["closed"] is False and w["threshold_min"] == 2400
    assert client.get("/attendance/week", params={"mon": "2026-11-17"}, headers=h).status_code == 400
    assert client.get("/attendance/day", params={"date": "2026/11/17"}, headers=h).status_code == 400


def test_admin_queue_shows_flags_member_does_not(client, auth):
    q = client.get("/admin/attendance/pending", headers=auth("u_fm")).json()
    jh = next(p for p in q["pending"] if p["uid"] == "u_jh")
    assert jh["kind"] == "dirIn" and {"반경 이탈", "값 고정"} <= set(jh["flags"])
    assert any(p["uid"] == "u_me" and p["kind"] == "dirOut" for p in q["pending"])
    assert q["ot_requests"][0]["name"] == "박지훈"
    mine = client.get("/attendance/day", params={"date": "2026-11-25"}, headers=auth("u_jh")).json()
    assert all("flags" not in p for p in mine["punches"])


def test_confirm_and_reject_with_audit(client, auth):
    adm = auth("u_fm")
    q = client.get("/admin/attendance/pending", headers=adm).json()["pending"]
    jh = next(p for p in q if p["uid"] == "u_jh")
    r = client.post(f"/admin/attendance/{jh['id']}/confirm", headers=adm)
    assert r.json()["status"] == "확정"
    me = next(p for p in q if p["uid"] == "u_me")
    assert client.post(f"/admin/attendance/{me['id']}/reject", headers=adm).json()["status"] == "반려"
    assert client.post(f"/admin/attendance/{me['id']}/confirm", headers=adm).status_code == 409   # 이미 반려
    q2 = client.get("/admin/attendance/pending", headers=adm).json()
    assert q2["pending"] == []
    whats = [a["what"] for a in client.get("/admin/audit", headers=adm).json()]
    assert "근태 확정" in whats and "근태 반려" in whats
    # 반려된 직퇴는 근무시간 산정에서 제외 → 11/26 근무가 열린 상태(미퇴근)로 바뀐다
    w = client.get("/attendance/week", params={"mon": "2026-11-23"}, headers=auth("u_me")).json()
    assert w["worked"] == 24 * 60 and next(r for r in w["rows"] if r["day"] == "2026-11-26")["open"] is True


def test_ot_request_flow(client, auth):
    me, adm = auth("u_jh"), auth("u_fm")
    assert client.post("/ot-requests", headers=me, json={"date": "2026-12-01", "start": "20:00", "end": "19:00", "reason": "야근"}).status_code == 400
    assert client.post("/ot-requests", headers=me, json={"date": "2026-12-01", "start": "19:00", "end": "21:00", "reason": ""}).status_code == 400
    r = client.post("/ot-requests", headers=me, json={"date": "2026-12-01", "start": "19:00", "end": "21:00", "reason": "배포 지원"})
    assert r.status_code == 200 and r.json()["status"] == "대기"
    assert client.post(f"/admin/ot-requests/{r.json()['id']}/approve", headers=me).status_code == 403
    assert client.post(f"/admin/ot-requests/{r.json()['id']}/approve", headers=adm).json()["status"] == "승인"
    assert client.post(f"/admin/ot-requests/{r.json()['id']}/reject", headers=adm).status_code == 409
    assert [x["status"] for x in client.get("/ot-requests", headers=me).json()][0] == "승인"


def test_idempotency_key_replays_same_response(client, auth, ctx):
    h = {**auth("u_fm"), "Idempotency-Key": "k-1"}
    r1 = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ})
    r2 = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ})   # 재시도: 409가 아니라 같은 응답
    assert r1.status_code == r2.status_code == 200 and r1.json() == r2.json()
    assert r1.json()["lat"] == 37.5351 and r1.json()["lng"] == 126.9028
    assert r2.headers.get("Idempotent-Replay") == "true"
    n = [p for p in ctx.repo.find("punches", {"uid": "u_fm"}) if p["t"].startswith("2026-11-27")]
    assert len(n) == 1


def test_idempotency_not_stored_for_errors(client, auth):
    h = {**auth("u_fm"), "Idempotency-Key": "k-2"}
    assert client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": BUSAN}).status_code == 422
    assert client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ}).status_code == 200   # 같은 키로 재시도 가능


def test_settings_changes_are_validated_and_applied(client, auth):
    own = auth("u_owner")
    s = client.get("/admin/settings", headers=own).json()
    assert len(s["sites"]) == 2 and len(s["orgs"]) == 8 and len(s["regimes"]) == 4
    assert client.patch("/admin/sites/s1", json={"r": 10}, headers=own).status_code == 422
    assert client.patch("/admin/sites/s1", json={"name": "고객사 파견지(판교)"}, headers=own).status_code == 409
    assert client.patch("/admin/sites/s1", json={"r": 50}, headers=own).json()["r"] == 50
    d = client.get("/attendance/day", headers=auth("u_fm")).json()
    assert d["site"]["r"] == 50                                               # 설정 변경이 즉시 판정에 반영
    assert client.delete("/admin/sites/s1", headers=own).status_code == 409   # 직원이 배정된 사업장
    assert client.patch("/admin/orgs/o6", json={"pay": "comp"}, headers=own).json()["pay"] == "comp"
    assert client.get("/attendance/day", headers=auth("u_fm")).json()["pay_mode"] == "comp"
    assert client.patch("/admin/regimes/R1", json={"start": "19:00"}, headers=own).status_code == 422
    r = client.put("/admin/rules", json={"holDays": [0, 6], "minWage": {"2026": 11000}}, headers=own).json()
    assert r["holDays"] == [0, 6] and r["minWage"]["2026"] == 11000
    assert client.put("/admin/rules", json={"thr": 0}, headers=own).status_code == 400
    assert client.post("/admin/holidays", json={"d": "2026-12-25", "n": "중복"}, headers=own).status_code == 409


def test_holiday_changes_weekly_schedule(client, auth):
    adm = auth("u_fm")
    base = client.get("/attendance/week", params={"mon": "2026-12-21"}, headers=auth("u_fm")).json()["sched"]
    assert base == 480 * 4                                                     # 성탄절(12/25) 제외
    client.delete("/admin/holidays/2026-12-25", headers=adm)
    assert client.get("/attendance/week", params={"mon": "2026-12-21"}, headers=auth("u_fm")).json()["sched"] == 480 * 5


def test_dev_clock_can_be_moved(client, auth):
    h = auth("u_fm")
    r = client.post("/dev/clock", json={"now": "2026-12-01T10:00:00"}, headers=h)
    assert r.json()["now"] == "2026-12-01T10:00:00+09:00"
    assert client.post("/dev/clock", json={"now": "garbage"}, headers=h).status_code == 400
    assert client.get("/attendance/day", headers=h).json()["date"] == "2026-12-01"


def test_auto_settle_job(ctx):
    from app.jobs import auto_settle
    assert auto_settle.run(ctx) == "자동 승인 0건"            # 시드 시점에 이미 정산됨


def test_dev_cors_allows_other_local_port_only(client):
    ok = {"Origin": "http://localhost:5500", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type,idempotency-key"}
    r = client.options("/auth/dev-login", headers=ok)
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "http://localhost:5500"
    bad = client.options("/auth/dev-login", headers={**ok, "Origin": "http://evil.example.com"})
    assert "access-control-allow-origin" not in bad.headers
    assert client.get("/healthz", headers={"Origin": "http://127.0.0.1:5500"}).headers["access-control-allow-origin"] == "http://127.0.0.1:5500"


def test_locate_names_registered_site_or_client(client, auth):
    h = auth("u_me")
    r = client.post("/attendance/locate", headers=h, json={"samples": HQ}).json()
    assert r["place"]["type"] == "site" and r["place"]["name"] == "본사" and r["own_site"]["inside"] and r["regime_type"] == "flex"
    assert r["name"] == "김서연" and r["rank"] == "차장"
    far = client.post("/attendance/locate", headers=h, json={"samples": BUSAN}).json()
    assert far["place"] is None and far["own_site"]["inside"] is False
    assert client.post("/attendance/locate", headers=h, json={"samples": HQ[:2]}).status_code == 400


def test_desktop_records_time_without_gps(client, auth, ctx):
    me = auth("u_me")                                                        # 로그인은 개발 모드에서(운영은 Google 로그인)
    object.__setattr__(ctx.settings, "dev_mode", False)
    try:
        r = client.post("/attendance/punch", headers=me, json={"kind": "in", "samples": []})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["kind"] == "in" and body["time_only"] is True and body["dist"] is None and body["status"] == "정상"
        blocked = client.post("/attendance/punch", headers=me, json={"kind": "out", "samples": HQ})
        assert blocked.status_code == 403 and blocked.json()["error"]["code"] == "mobile_only"
        out = client.post("/attendance/punch", headers=me, json={"kind": "out"})
        assert out.status_code == 200 and out.json()["time_only"] is True
        assert client.post("/attendance/punch", headers=me, json={"kind": "field", "samples": []}).status_code == 400
        assert client.post("/attendance/locate", headers=me, json={"samples": HQ}).status_code == 403
    finally:
        object.__setattr__(ctx.settings, "dev_mode", True)


def test_field_regime_records_only_field_and_mobile_only_outside_dev(client, auth, ctx):
    jh = auth("u_jh")                                                        # 외근직
    r = client.post("/attendance/punch", headers=jh, json={"kind": "in", "samples": HQ})
    assert r.status_code == 422 and r.json()["error"]["code"] == "field_regime"
    assert client.post("/attendance/punch", headers=jh, json={"kind": "field", "samples": HQ}).status_code == 200
    me = auth("u_me")
    object.__setattr__(ctx.settings, "dev_mode", False)                      # 운영 모드: 휴대폰 + 설치 앱(PWA) + 위치 동의
    try:
        r = client.post("/attendance/punch", headers=me, json={"kind": "in", "samples": HQ})
        assert r.status_code == 403 and r.json()["error"]["code"] == "mobile_only"
        assert client.post("/attendance/locate", headers=me, json={"samples": HQ}).status_code == 403
        iphone_ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148"
        ipad = {**me, "User-Agent": "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Mobile/15E148", "X-App-Mode": "pwa"}
        assert client.post("/attendance/locate", headers=ipad, json={"samples": HQ}).json()["error"]["code"] == "mobile_only"     # iPad: 시간만
        tab = {**me, "User-Agent": "Mozilla/5.0 (Linux; Android 14; SM-X710) Safari/537.36", "X-App-Mode": "pwa"}                   # 안드로이드 태블릿
        assert client.post("/attendance/locate", headers=tab, json={"samples": HQ}).json()["error"]["code"] == "mobile_only"
        browser = {**me, "User-Agent": iphone_ua}
        assert client.post("/attendance/locate", headers=browser, json={"samples": HQ}).json()["error"]["code"] == "pwa_only"    # 폰 브라우저: 시간만
        app_ = {**me, "User-Agent": iphone_ua, "X-App-Mode": "pwa"}
        assert client.post("/attendance/locate", headers=app_, json={"samples": HQ}).json()["error"]["code"] == "geo_consent"     # 동의 전
        info = client.get("/attendance/geo-consent", headers=me).json()
        assert info["required"] and "위치정보" in info["text"] and info["consent"] is None
        assert client.post("/attendance/geo-consent", headers=me, json={"agree": True}).json()["consent"]["ver"] == "v1"
        assert client.post("/attendance/locate", headers=app_, json={"samples": HQ}).status_code == 200
        android = {**me, "User-Agent": "Mozilla/5.0 (Linux; Android 14; SM-S921N) Mobile Safari/537.36", "X-App-Mode": "pwa"}
        assert client.post("/attendance/locate", headers=android, json={"samples": HQ}).status_code == 200
        client.post("/attendance/geo-consent", headers=me, json={"agree": False})                       # 철회 → 다시 막힘
        assert client.post("/attendance/locate", headers=app_, json={"samples": HQ}).json()["error"]["code"] == "geo_consent"
        assert any(a["what"] == "위치정보 수집 동의 철회" for a in ctx.repo.find("audit"))
    finally:
        object.__setattr__(ctx.settings, "dev_mode", True)


def test_admin_records_by_period_with_counts_and_ot_list(client, auth):
    adm, tl = auth("u_fm"), auth("u_tl")
    w = client.get("/admin/attendance/records", params={"start": "2026-11-23", "end": "2026-11-29"}, headers=adm).json()
    assert w["rows"] and all("2026-11-23" <= r["t"][:10] <= "2026-11-29" for r in w["rows"])
    assert [r["t"] for r in w["rows"]] == sorted((r["t"] for r in w["rows"]), reverse=True)              # 최신순
    c = w["counts"]
    assert c["all"] == len(w["rows"]) and c["wait"] >= 1 and c["flag_all"] >= c["flag"] >= 1 and c["in"] + c["out"] + c["field"] <= c["all"]
    m = client.get("/admin/attendance/records", params={"start": "2026-11-01", "end": "2026-11-30"}, headers=adm).json()
    assert m["counts"]["all"] >= c["all"]
    assert {r["name"] for r in client.get("/admin/attendance/records", params={"start": "2026-11-01", "end": "2026-11-30"}, headers=tl).json()["rows"]} <= {"김서연", "박지훈", "이한솔"}
    assert client.get("/admin/attendance/records", params={"start": "2026-11-30", "end": "2026-11-01"}, headers=adm).status_code == 400
    assert client.get("/admin/attendance/records", params={"start": "2026-11-01", "end": "2026-11-30"}, headers=auth("u_me")).status_code == 403
    o = client.get("/admin/ot-requests", params={"start": "2026-11-01", "end": "2026-11-30"}, headers=adm).json()
    assert o["pending_total"] >= 1 and o["rows"][0]["status"] == "대기" and o["rows"][0]["name"] == "박지훈"


def test_week_rows_have_in_out_clock(client, auth):
    """주간 근무시간 표의 '출근-퇴근' 칸: 날짜별 첫 출근·마지막 퇴근 시각(0시 기준 분), 기록 없는 날은 None."""
    w = client.get("/attendance/week?mon=2026-11-16", headers=auth("u_me")).json()
    worked = [r for r in w["rows"] if r["net"]]
    assert worked and all(r["t_in"] is not None and r["t_out"] is not None and r["t_in"] < r["t_out"] for r in worked)
    assert all(r["t_in"] is None for r in w["rows"] if not r["net"] and not r["open"])
