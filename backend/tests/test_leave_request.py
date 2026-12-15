"""v4.98 휴가: 여러 날·복합(오후반차~연차~오전반차) · 근로제도 1일 길이 · 보상휴가 30분 단위 · 취소(원장 복원) · 묶음 승인 · 알림.
오늘 = 2026-11-27(금). 12/2(수)~12/7(월) 사이 주말 12/5·12/6."""


def post(client, h, **b):
    return client.post("/leaves", headers=h, json=b)


def bal(client, h):
    return client.get("/leaves/balance", headers=h).json()


def chat_texts(ctx, uid):
    d = ctx.repo.get("my_chat", f"{uid}_2026-11-27") or {}
    return [m["text"] for m in d.get("msgs", [])]


def test_multi_day_composite_request_is_one_group(client, auth, ctx):
    h = auth("u_me")
    r = post(client, h, date="2026-12-02", end="2026-12-07", part="pm", end_part="am", type="연차")
    assert r.status_code == 200, r.text
    j = r.json()
    assert [(i["date"], i["unit"]) for i in j["items"]] == [("2026-12-02", "pm"), ("2026-12-03", "day"), ("2026-12-04", "day"), ("2026-12-07", "am")]
    assert j["balance"]["this"] == 3 and j["balance"]["unit"] == "일"
    assert j["balance"]["after"] == round(j["balance"]["now"] - j["balance"]["pending"] - 3, 2)
    assert "12/2(수) 오후반차 ~ 12/7(월) 오전반차 연차 4일간 (3일)" in j["summary"]
    assert len({l["group"] for l in ctx.repo.find("leaves", {"uid": "u_me"}) if l["date"] >= "2026-12-02"}) == 1
    # 같은 날 겹침은 막힌다
    assert post(client, h, date="2026-12-03", type="연차", part="am").status_code == 409
    # 첫날 오전반차·마지막 날 오후반차는 여러 날 신청에 쓸 수 없다
    assert post(client, h, date="2026-12-08", end="2026-12-09", part="am", type="연차").status_code == 400


def test_group_approval_consumes_all_days_and_notifies(client, auth, ctx):
    h = auth("u_me")
    before = bal(client, h)["annual_left"]
    lid = post(client, h, date="2026-12-02", end="2026-12-04", type="연차").json()["id"]
    assert any("휴가 신청" in t and "김서연" in t for t in chat_texts(ctx, "u_fm"))          # 관리자에게 알림
    r = client.post(f"/admin/leaves/{lid}/approve", headers=auth("u_fm"))
    assert r.status_code == 200 and r.json()["count"] == 3
    assert all(l["status"] == "승인" for l in ctx.repo.find("leaves", {"uid": "u_me"}) if "2026-12-02" <= l["date"] <= "2026-12-04")
    assert bal(client, h)["annual_left"] == round(before - 3, 2)
    assert any("휴가 승인" in t for t in chat_texts(ctx, "u_me"))                            # 본인에게 알림


def test_cancel_pending_and_approved_restores_ledger(client, auth, ctx):
    h, adm = auth("u_me"), auth("u_fm")
    before = bal(client, h)
    a = post(client, h, date="2026-12-02", type="연차").json()["id"]
    assert client.post(f"/leaves/{a}/cancel", headers=h).json()["cancelled"] == 1            # 대기 → 취소
    assert ctx.repo.get("leaves", a)["status"] == "취소"
    b = post(client, h, date="2026-12-03", type="보상휴가").json()["id"]
    client.post(f"/admin/leaves/{b}/approve", headers=adm)
    assert bal(client, h)["comp_balance"] == before["comp_balance"] - 8
    r = client.post(f"/leaves/{b}/cancel", headers=h)
    assert r.status_code == 200
    assert bal(client, h)["comp_balance"] == before["comp_balance"]                          # 원장 복원
    assert bal(client, h)["annual_left"] == before["annual_left"]
    assert any("휴가 취소" in t for t in chat_texts(ctx, "u_fm"))
    # 취소한 날은 다시 신청할 수 있다
    assert post(client, h, date="2026-12-03", type="연차").status_code == 200


def test_past_approved_only_admin_can_cancel(client, auth, ctx, app):
    h, adm = auth("u_me"), auth("u_fm")
    lid = post(client, h, date="2026-11-30", type="연차").json()["id"]
    client.post(f"/admin/leaves/{lid}/approve", headers=adm)
    from datetime import timedelta
    ctx.clock.set(ctx.clock.now() + timedelta(days=4))               # 12/1(화): 11/30 은 지난 날
    r = client.post(f"/leaves/{lid}/cancel", headers=h)
    assert r.status_code == 409 and r.json()["error"]["code"] == "not_cancellable"
    assert client.post(f"/admin/leaves/{lid}/cancel", headers=adm).status_code == 200
    assert any("관리자" in t for t in chat_texts_any(ctx, "u_me"))


def chat_texts_any(ctx, uid):
    return [m["text"] for d in ctx.repo.find("my_chat", {"uid": uid}) for m in d.get("msgs", [])]


def test_day_length_follows_regime(client, auth, ctx):
    """주 35h 근로제도: 종일 7h, 반차 3.5h. 연차는 1일·0.5일, 보상휴가는 7h·3.5h 차감."""
    r1 = ctx.repo.get("regimes", "R1")
    ctx.repo.put("regimes", "R7", {**r1, "id": "R7", "name": "단축", "target": 35})
    u = ctx.repo.get("users", "u_me")
    ctx.repo.update("users", "u_me", {"hr": {**u["hr"], "regime": "R7"}})
    h = auth("u_me")
    j = post(client, h, date="2026-12-02", type="보상휴가").json()
    assert j["hours"] == 7 and j["balance"]["this"] == 7
    j = post(client, h, date="2026-12-03", type="연차", part="am").json()
    assert j["hours"] == 3.5 and j["balance"]["this"] == 0.5
    # 승인 뒤 주간 소정: 35h × (1 - 0.5 반차 비중 / 5)
    client.post(f"/admin/leaves/{j['id']}/approve", headers=auth("u_fm"))
    w = client.get("/attendance/week", params={"mon": "2026-11-30"}, headers=h).json()
    assert w["sched"] == round(35 * 60 * 4.5 / 5)


def test_comp_leave_in_30_minute_units(client, auth, ctx):
    h = auth("u_me")
    assert post(client, h, date="2026-12-02", type="보상휴가", unit="hours", hours=1.25).status_code == 400   # 30분 단위 아님
    assert post(client, h, date="2026-12-02", type="연차", unit="hours", hours=2).status_code == 400          # 연차는 시간 단위 없음
    assert post(client, h, date="2026-12-02", type="보상휴가", unit="hours", hours=8).status_code == 400      # 1일 이상이면 종일로
    r = post(client, h, date="2026-12-02", type="보상휴가", unit="hours", hours=1.5, pos="start")
    assert r.status_code == 200 and r.json()["items"][0]["label"] == "1.5시간(출근 늦춤)"
    assert r.json()["balance"]["this"] == 1.5
    # 같은 날 일찍 퇴근 2시간도 가능(합이 하루 이하), 오전반차는 출근 늦춤과 겹쳐 불가
    assert post(client, h, date="2026-12-02", type="보상휴가", unit="hours", hours=2, pos="end").status_code == 200
    assert post(client, h, date="2026-12-02", type="연차", part="am").status_code == 409
    # 승인 → 그날 지각 기준이 1.5h 뒤로(10:00 → 11:30, 시차 근무)
    lid = r.json()["id"]
    client.post(f"/admin/leaves/{lid}/approve", headers=auth("u_fm"))
    from app.services.attendance_service import leave_map
    e = leave_map(ctx, "u_me")["2026-12-02"]
    assert e["front"] == 90 and abs(e["frac"] - 1.5 / 8) < 1e-6


def test_preview_does_not_save(client, auth, ctx):
    h = auth("u_me")
    n = len(ctx.repo.find("leaves"))
    r = client.post("/leaves/preview", headers=h, json={"date": "2026-12-02", "end": "2026-12-04", "type": "연차"})
    assert r.status_code == 200 and r.json()["balance"]["this"] == 3 and len(r.json()["items"]) == 3
    assert len(ctx.repo.find("leaves")) == n
    r = client.post("/leaves/preview", headers=h, json={"date": "2026-12-05", "type": "연차"})                 # 토요일
    assert r.status_code == 422


def test_cancelled_leave_not_counted_and_others_cannot_cancel(client, auth, ctx):
    h = auth("u_me")
    lid = post(client, h, date="2026-12-02", type="연차").json()["id"]
    assert client.post(f"/leaves/{lid}/cancel", headers=auth("u_jh")).status_code == 403
    client.post(f"/leaves/{lid}/cancel", headers=h)
    mine = client.get("/leaves", headers=h).json()
    row = next(l for l in mine if l["id"] == lid)
    assert row["status"] == "취소" and row["can_cancel"] is False


def test_auto_punch_skips_full_day_leave_in_short_regime(client, auth, ctx):
    """주 35h 근로제도의 종일 휴가(7h 저장)도 자동 출퇴근은 '오늘은 휴가'로 본다."""
    r1 = ctx.repo.get("regimes", "R1")
    ctx.repo.put("regimes", "R7", {**r1, "id": "R7", "name": "단축", "target": 35})
    u = ctx.repo.get("users", "u_me")
    ctx.repo.update("users", "u_me", {"hr": {**u["hr"], "regime": "R7"}})
    lid = post(client, auth("u_me"), date="2026-11-27", type="연차").json()["id"]
    client.post(f"/admin/leaves/{lid}/approve", headers=auth("u_fm"))
    from app.services.attendance_service import leave_map
    assert leave_map(ctx, "u_me")["2026-11-27"]["hours"] == 7
    from app.services import auto_punch_service as ap
    ap.apply_settings(ctx, ctx.repo.get("users", "u_me"), "켜기")
    p = ap.today_plan(ctx, ctx.repo.get("users", "u_me"))
    assert p["ok"] is False and p["why"] == "오늘은 휴가입니다."
