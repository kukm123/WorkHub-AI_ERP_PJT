"""연차·월차 자동 부여(입사일/회계연도 기준), 3년 선입선출 원장, 선사용 상계, 월차 출근율, 반차(오전/오후), 휴일 등록 차단."""
import pytest

from app.domain import annual_leave as al
from app.domain.dates import add_days, dow_of
from app.jobs import leave_accrual

R = al.merged({"accrualFrom": "2025-01-01"})
HR = {"empNo": "E-0200", "dept": "개발1팀", "rank": "사원", "hire": "2026-10-01", "org": "o4", "site": "s1", "leave": 0}


# ===================== 도메인 =====================
def test_entitled_days_follows_statute():
    got = {n: al.entitled_days(n, R) for n in (0, 1, 2, 3, 4, 5, 6, 7, 11, 21, 22, 40)}
    assert got == {0: 0, 1: 15, 2: 15, 3: 16, 4: 16, 5: 17, 6: 17, 7: 18, 11: 20, 21: 25, 22: 25, 40: 25}   # 3년차부터 2년마다 +1, 최대 25


def test_full_years_edges():
    assert al.full_years("2022-02-01", "2026-01-31") == 3 and al.full_years("2022-02-01", "2026-02-01") == 4
    assert al.full_years("2024-02-29", "2025-02-28") == 0 and al.full_years("2024-02-29", "2025-03-01") == 1


def test_hire_basis_candidates_monthly_then_first_annual():
    c = al.candidates("2025-03-15", "2026-03-20", R)
    m = [x for x in c if x["kind"] == "monthly"]
    assert [x["key"] for x in m] == [f"m{k}" for k in range(1, 12)]                     # 1년 미만: 월차 최대 11개
    assert m[0]["date"] == "2025-04-15" and m[0]["period"] == ("2025-03-15", "2025-04-14") and m[-1]["date"] == "2026-02-15"
    a = [x for x in c if x["kind"] == "annual"]
    assert [(x["key"], x["date"], x["days"]) for x in a] == [("a1", "2026-03-15", 15)]  # 만 1년 후 연차 15일


def test_fiscal_basis_requires_one_full_year_at_fiscal_start():
    r = al.merged({"accrualFrom": "2025-01-01", "basis": "fiscal", "fiscalStart": "01-01"})
    a = [x for x in al.candidates("2025-07-01", "2027-02-01", r) if x["kind"] == "annual"]
    assert [(x["key"], x["date"], x["days"]) for x in a] == [("a1", "2026-07-01", 15)]   # 1년 도달일에 첫 부여(공백 없음), 다음은 1년 뒤 시작일
    r = al.merged({"accrualFrom": "2022-01-01", "basis": "fiscal", "fiscalStart": "01-01"})
    a = [x for x in al.candidates("2022-03-01", "2026-01-05", r) if x["kind"] == "annual"]
    assert [(x["date"], x["days"]) for x in a] == [("2023-03-01", 15), ("2025-01-01", 15), ("2026-01-01", 16)]   # 1년 도달 → 1년 뒤 첫 시작일(2025) → 2026(근속 3년 16일)


def test_accrual_from_cuts_earlier_grants():
    r = al.merged({"accrualFrom": "2026-01-01"})
    assert [x["date"] for x in al.candidates("2020-01-02", "2026-11-27", r) if x["kind"] == "annual"] == ["2026-01-02"]


def test_lots_fifo_three_year_window_and_expiry_boundary():
    ev = [{"id": f"g{y}", "kind": "grant", "date": f"{y}-02-01", "days": 5, "label": ""} for y in (2023, 2024, 2025, 2026)]
    on = "2026-11-27"
    valid = [l["id"] for l in al.lots(ev, on, 3) if l["valid"]]
    assert valid == ["g2024", "g2025", "g2026"]                                     # 올해·1년 전·2년 전, 2023 부여분은 소멸
    assert al.balance(ev, on, 3) == 15
    plan, adv = al.plan_use(ev, 7, on, 3, 15)
    assert plan == [("g2024", 5), ("g2025", 2)] and adv == 0                        # 오래된 것부터
    one = [{"id": "g", "kind": "grant", "date": "2023-11-27", "days": 3}]
    assert al.balance(one, "2026-11-26", 3) == 3 and al.balance(one, "2026-11-27", 3) == 0
    assert [l["lost"] for l in al.lots(one, "2026-11-27", 3)] == [3]


def test_advance_use_cap_and_offset_on_next_grant():
    ev = [{"id": "g1", "kind": "grant", "date": "2026-02-01", "days": 2}]
    plan, adv = al.plan_use(ev, 5, "2026-03-01", 3, 15)
    assert plan == [("g1", 2)] and adv == 3
    ev += [{"id": "u1", "kind": "use", "lot": "g1", "days": 2}, {"id": "u2", "kind": "use", "lot": None, "days": 3}]
    assert al.debt(ev) == 3 and al.balance(ev, "2026-03-01", 3) == -3
    with pytest.raises(ValueError):
        al.plan_use(ev, 13, "2026-03-01", 3, 15)                                    # 이미 선사용 3 + 13 > 한도 15
    ev += [{"id": "g2", "kind": "grant", "date": "2027-02-01", "days": 15}, {"id": "o1", "kind": "offset", "lot": "g2", "days": 3}]
    assert al.debt(ev) == 0 and al.balance(ev, "2027-02-02", 3) == 12              # 다음 부여 15일에서 3일 상계


def test_attendance_rate_counts_leave_as_attended():
    rate, sched, att = al.attendance_rate(["2026-10-05"], "2026-10-01", "2026-10-07", {"2026-10-01", "2026-10-02"}, {"2026-10-06"})
    assert (sched, att) == (4, 3) and rate == 75.0                                  # 10/1,2,6,7 소정(10/3·4 주말, 10/5 공휴일)
    assert al.attendance_rate([], "2026-10-03", "2026-10-04", set(), set())[0] == 100.0   # 소정근로일 없음


# ===================== 서비스·API =====================
def balance(client, h, on=None):
    return client.get("/leaves/balance", params={"on": on} if on else None, headers=h).json()


def test_seeded_annual_balances_from_hire_anniversaries(client, auth):
    me = balance(client, auth("u_me"))
    assert me["annual_left"] == 16 and me["annual_debt"] == 0
    lot = me["annual_lots"][0]
    assert (lot["label"], lot["date"], lot["days"], lot["expire"]) == ("연차(입사 4주년)", "2026-02-01", 16, "2029-02-01")
    assert balance(client, auth("u_fm"))["annual_left"] == 17 and balance(client, auth("u_jh"))["annual_left"] == 16
    rows = {r["name"]: r for r in client.get("/admin/leave-status", headers=auth("u_fm")).json()["rows"]}
    assert rows["한대표"]["balance"] == 17 and rows["한대표"]["years"] == 6
    assert rows["김서연"]["next"] == {"date": "2027-02-01", "label": "연차(입사 5주년)", "days": 17, "kind": "annual"}


def test_accrual_is_idempotent_and_job_runs(client, auth, ctx):
    assert leave_accrual.run(ctx) == "연차 부여 5건"
    n = len(ctx.repo.find("leave_ledger"))
    assert leave_accrual.run(ctx) == "연차 부여 0건" and len(ctx.repo.find("leave_ledger")) == n
    r = client.post("/admin/leave-accrual/run", headers=auth("u_fm"))
    assert r.status_code == 200 and r.json()["made"] == 0
    assert client.post("/admin/leave-accrual/run", headers=auth("u_me")).status_code == 403


def test_annual_use_is_fifo_and_recorded_per_lot(client, auth, ctx):
    h = auth("u_me")
    r = client.post("/leaves", headers=h, json={"date": "2026-12-01", "type": "연차", "hours": 8})
    assert r.status_code == 200 and r.json()["status"] == "대기"
    assert ctx.repo.find("leave_ledger", {"uid": "u_me", "kind": "use"}) == []
    assert balance(client, h)["annual_left"] == 16
    assert client.post(f"/admin/leaves/{r.json()['id']}/approve", headers=auth("u_fm")).status_code == 200
    uses = ctx.repo.find("leave_ledger", {"uid": "u_me", "kind": "use"})
    assert [(u["days"], bool(u["lot"])) for u in uses] == [(1.0, True)]
    assert balance(client, h)["annual_left"] == 15


def test_advance_use_then_offset_by_next_grant_and_three_year_window(client, auth, ctx):
    adm, me = auth("u_fm"), auth("u_me")
    r = client.post("/admin/leave-ledger/adjust", json={"uid": "u_me", "days": -20, "reason": "선사용 시연"}, headers=adm)
    assert r.status_code == 200
    b = balance(client, me)
    assert b["annual_left"] == -4 and b["annual_debt"] == 4                         # 16일 + 선사용 4일
    assert client.post("/admin/leave-ledger/adjust", json={"uid": "u_me", "days": -40, "reason": "한도 초과"}, headers=adm).status_code == 422
    # 다음 부여(2027-02-01, 근속 5년 = 17일)에서 선사용 4일 상계
    client.post("/dev/clock", json={"now": "2027-02-02T09:00:00"}, headers=adm)
    b = balance(client, auth("u_me"))
    assert b["annual_debt"] == 0 and b["annual_left"] == 13
    assert [e["days"] for e in ctx.repo.find("leave_ledger", {"uid": "u_me", "kind": "offset"})] == [4]
    # 2029-02-02: 2026-02 부여분은 3년이 지나 소멸, 올해(2029)·1년 전·2년 전 부여분만 남음
    client.post("/dev/clock", json={"now": "2029-02-02T09:00:00"}, headers=adm)
    b = balance(client, auth("u_me"))
    valid = [(l["date"], l["days"]) for l in b["annual_lots"] if l["valid"]]
    assert valid == [("2027-02-01", 17), ("2028-02-01", 17), ("2029-02-01", 18)]
    assert b["annual_left"] == 17 - 4 + 17 + 18 and any(not l["valid"] for l in b["annual_lots"])


def test_negative_adjust_needs_reason_and_positive_adjust_offsets_debt(client, auth):
    adm = auth("u_fm")
    assert client.post("/admin/leave-ledger/adjust", json={"uid": "u_me", "days": 2, "reason": ""}, headers=adm).status_code == 400
    assert client.post("/admin/leave-ledger/adjust", json={"uid": "u_me", "days": 0, "reason": "x요"}, headers=adm).status_code == 400
    client.post("/admin/leave-ledger/adjust", json={"uid": "u_me", "days": -18, "reason": "선사용"}, headers=adm)
    assert balance(client, auth("u_me"))["annual_left"] == -2
    client.post("/admin/leave-ledger/adjust", json={"uid": "u_me", "days": 5, "reason": "포상 휴가"}, headers=adm)
    b = balance(client, auth("u_me"))
    assert b["annual_debt"] == 0 and b["annual_left"] == 3
    assert any("관리자 조정" in l["label"] for l in b["annual_lots"])


def new_employee(client, auth, email, hire, leave=0, uid_name="신입"):
    s = client.post("/auth/dev-signup", json={"email": email, "name": uid_name}).json()
    uid = s["user"]["id"]
    hr = {**HR, "hire": hire, "leave": leave, "empNo": "E-" + email[:4]}
    assert client.post(f"/admin/users/{uid}/approve", json={"hr": hr}, headers=auth("u_fm")).status_code == 200
    return uid


def weekdays(start, n):
    out, d = [], start
    while len(out) < n:
        if 1 <= dow_of(d) <= 5:
            out.append(d)
        d = add_days(d, 1)
    return out


def punch_days(ctx, uid, days):
    for d in days:
        ctx.repo.add("punches", {"uid": uid, "t": f"{d}T09:00:00+09:00", "kind": "in", "status": "정상", "samples": [], "pos": {},
                                 "site": "s1", "site_name": "본사", "dist": 0, "by": None, "reviewed": False}, prefix="p_")


def test_monthly_leave_granted_at_80_percent_attendance_boundary(client, auth, ctx):
    # 2026-10 소정근로일 22일: 18일 출근(81.8%) → 월차 1개, 다른 직원 17일(77.3%) → 미달
    ok = new_employee(client, auth, "ok.user@gmail.com", "2026-10-01")
    low = new_employee(client, auth, "low.user@gmail.com", "2026-10-01")
    punch_days(ctx, ok, weekdays("2026-10-01", 18))
    punch_days(ctx, low, weekdays("2026-10-01", 17))
    b = balance(client, auth(ok))
    assert b["annual_left"] == 1 and "월차(1개월차)" in b["annual_lots"][0]["label"] and "82%" in b["annual_lots"][0]["label"]
    assert b["annual_lots"][0]["date"] == "2026-11-01"
    b2 = balance(client, auth(low))
    assert b2["annual_left"] == 0 and not b2["annual_lots"]
    skip = ctx.repo.find("leave_ledger", {"uid": low, "kind": "skip"})
    assert len(skip) == 1 and "77%" in skip[0]["note"] and "17/22" in skip[0]["note"]
    assert len(ctx.repo.find("leave_ledger", {"uid": ok, "kind": "grant"})) == 1       # 재조회해도 중복 부여 없음


def test_monthly_advance_use_is_offset_by_next_month_grant(client, auth, ctx):
    uid = new_employee(client, auth, "adv.user@gmail.com", "2026-10-01")
    punch_days(ctx, uid, weekdays("2026-10-01", 20))
    h = auth(uid)
    assert balance(client, h)["annual_left"] == 1                                  # 11/01 월차 1개
    a = client.post("/leaves", headers=h, json={"date": "2026-12-01", "type": "연차", "hours": 8})
    c = client.post("/leaves", headers=h, json={"date": "2026-12-02", "type": "연차", "hours": 8})   # 1일 선사용
    assert a.status_code == c.status_code == 200
    fm = auth("u_fm")
    assert client.post(f"/admin/leaves/{a.json()['id']}/approve", headers=fm).status_code == 200
    assert client.post(f"/admin/leaves/{c.json()['id']}/approve", headers=fm).status_code == 200
    b = balance(client, h)
    assert b["annual_left"] == -1 and b["annual_debt"] == 1
    punch_days(ctx, uid, weekdays("2026-11-02", 18))                               # 11월 출근
    client.post("/dev/clock", json={"now": "2026-12-02T09:00:00"}, headers=auth("u_fm"))
    b = balance(client, auth(uid))
    assert b["annual_debt"] == 0 and b["annual_left"] == 0                         # 12/01 월차 1개가 선사용 1일을 상계
    assert [e["days"] for e in ctx.repo.find("leave_ledger", {"uid": uid, "kind": "offset"})] == [1]


def test_opening_balance_and_basis_switch_to_fiscal(client, auth):
    uid = new_employee(client, auth, "open.user@gmail.com", "2020-05-01", leave=7)
    lots = balance(client, auth(uid))["annual_lots"]
    assert [(l["label"], l["date"], l["days"]) for l in lots if l["label"] == "기초 이월"] == [("기초 이월", "2026-01-01", 7)]
    own = auth("u_owner")
    assert client.put("/admin/leave-rules", json={"basis": "fiscal", "fiscalStart": "01-01"}, headers=own).json()["basis"] == "fiscal"
    jh = balance(client, auth("u_jh"))["annual_lots"]                              # 2022-07-11 입사: 2026-01-01 회계연도에 근속 3년 → 16일
    assert [(l["label"], l["date"], l["days"]) for l in jh] == [("연차(2026년 회계연도, 근속 3년)", "2026-01-01", 16)]


def test_leave_rules_permissions_and_validation(client, auth):
    assert client.get("/admin/leave-rules", headers=auth("u_fm")).json()["carryYears"] == 3
    assert client.put("/admin/leave-rules", json={"carryYears": 2}, headers=auth("u_fm")).status_code == 403
    own = auth("u_owner")
    for bad in ({"basis": "x"}, {"fiscalStart": "13-01"}, {"carryYears": 2}, {"baseDays": 20}, {"monthlyThreshold": 120}, {"accrualFrom": "bad"}, {"maxDays": 10}):
        assert client.put("/admin/leave-rules", json=bad, headers=own).status_code in (400, 422), bad
    assert client.put("/admin/leave-rules", json={"monthlyThreshold": 90, "advanceMax": 5}, headers=own).json()["monthlyThreshold"] == 90


# ===================== 반차·휴일 =====================
def post_leave(client, h, **kw):
    return client.post("/leaves", headers=h, json=kw)


def test_half_day_rules_morning_afternoon(client, auth):
    h = auth("u_me")
    assert post_leave(client, h, date="2026-12-08", type="연차", hours=4).status_code == 400                      # 오전/오후 필수
    assert post_leave(client, h, date="2026-12-08", type="연차", hours=4, half="xx").status_code == 400
    assert post_leave(client, h, date="2026-12-08", type="연차", hours=4, half="am").json()["half"] == "am"      # 오전반차
    assert post_leave(client, h, date="2026-12-08", type="연차", hours=4, half="am").status_code == 409        # 오전 중복
    assert post_leave(client, h, date="2026-12-08", type="보상휴가", hours=4, half="pm").status_code == 200      # 오후는 보상휴가로 가능
    assert post_leave(client, h, date="2026-12-08", type="연차", hours=4, half="pm").status_code == 409
    assert post_leave(client, h, date="2026-12-08", type="연차", hours=8).status_code == 409                    # 종일은 불가
    assert post_leave(client, h, date="2026-12-09", type="연차", hours=8, half="am").json()["half"] is None   # 종일이면 half 무시
    assert post_leave(client, h, date="2026-12-09", type="연차", hours=4, half="pm").status_code == 409
    fm = auth("u_fm")
    for lv in client.get("/leaves", headers=h).json():
        if lv.get("status") == "대기":
            assert client.post(f"/admin/leaves/{lv['id']}/approve", headers=fm).status_code == 200
    assert balance(client, h)["annual_left"] == 16 - 0.5 - 1


def test_leave_not_allowed_on_weekend_or_holiday(client, auth):
    h = auth("u_me")
    for d in ("2026-11-28", "2026-11-29", "2026-12-25"):                          # 토·일·성탄절
        r = post_leave(client, h, date=d, type="연차", hours=8)
        assert r.status_code == 422 and r.json()["error"]["code"] == "non_workday", d
    assert balance(client, h)["annual_left"] == 16


def test_half_day_reduces_scheduled_hours_and_shifts_lateness(client, auth):
    h, fm = auth("u_me"), auth("u_fm")
    approve = lambda r: client.post(f"/admin/leaves/{r.json()['id']}/approve", headers=fm)
    assert approve(post_leave(client, h, date="2026-12-08", type="연차", hours=4, half="am")).status_code == 200
    w = client.get("/attendance/week", params={"mon": "2026-12-07"}, headers=h).json()
    assert w["sched"] == 40 * 60 - 240 and next(r for r in w["rows"] if r["day"] == "2026-12-08")["leave_half"] == "am"
    held = post_leave(client, h, date="2026-12-09", type="연차", hours=8)
    assert held.json()["status"] == "대기" and client.get("/attendance/week", params={"mon": "2026-12-07"}, headers=h).json()["sched"] == w["sched"]
    assert approve(held).status_code == 200
    w = client.get("/attendance/week", params={"mon": "2026-12-07"}, headers=h).json()
    assert w["sched"] == 40 * 60 - 240 - 480


def test_lateness_and_early_leave_via_api_for_fixed_regime(client, auth):
    fm, adm = auth("u_fm"), auth("u_fm")                                            # 일반 근무(09:00~18:00)
    from tests.conftest import HQ
    client.post("/dev/clock", json={"now": "2026-11-30T09:20:00"}, headers=fm)
    assert client.post("/attendance/punch", headers=fm, json={"kind": "in", "samples": HQ}).status_code == 200
    client.post("/dev/clock", json={"now": "2026-11-30T17:30:00"}, headers=fm)
    assert client.post("/attendance/punch", headers=fm, json={"kind": "out", "samples": HQ}).status_code == 200
    w = client.get("/attendance/week", params={"mon": "2026-11-30"}, headers=fm).json()
    row = w["rows"][0]
    assert (row["late"], row["early"]) == (20, 30) and (w["late_days"], w["late_min"], w["early_days"], w["early_min"]) == (1, 20, 1, 30)
    o = client.get("/admin/weeks", params={"mon": "2026-11-30"}, headers=adm).json()
    me = next(r for r in o["rows"] if r["name"] == "오지원")
    assert me["late_min"] == 20 and me["early_min"] == 30
    others = [r for r in o["rows"] if r["name"] != "오지원"]
    assert all(r["late_min"] == 0 and r["early_min"] == 0 for r in others)         # 외근직·시차(출근 없음) 등


def test_legal_rules_are_fixed_and_52h_limit(client, auth):
    own = auth("u_owner")
    r = client.get("/admin/leave-rules", headers=own).json()
    assert (r["carryYears"], r["baseDays"], r["extraEveryYears"], r["maxDays"]) == (3, 15, 2, 25)
    assert [al.entitled_days(n, al.merged(None)) for n in (1, 2, 3, 4, 5, 22, 30)] == [15, 15, 16, 16, 17, 25, 25]
    reg = lambda rid, body: client.patch(f"/admin/regimes/{rid}", json=body, headers=own)
    assert reg("R1", {"target": 10}).json()["target"] == 40                                  # 주간 근무시간은 입력 불가, 자동 계산
    assert reg("R1", {"target": 40, "start": "06:00", "end": "18:00"}).status_code == 422      # (12h-1h) × 5 = 55h
    r3 = reg("R3", {"start": "06:00", "end": "22:00"})                                       # (16h-1h)×5 = 75h → 설정 불가
    assert r3.status_code == 422 and r3.json()["error"]["code"] == "over_52"
    assert reg("R3", {"start": "08:00", "end": "20:00", "brk": 60}).status_code == 422           # 화면 예: (12h-1h)×5 = 55h
    r3 = reg("R3", {"start": "08:00", "end": "20:00", "brk": 120})                             # (12h-2h)×5 = 50h → 가능
    assert r3.status_code == 200 and r3.json()["target"] == 40                                 # 인정 주간 근무시간은 기준 직군(일반 근무)
    assert reg("R3", {"brk": 45}).status_code == 400                                           # 외근 휴게는 30·60·90·120 중 택1
    assert reg("R4", {"brk": 90}).json()["brk"] == 90 and reg("R4", {"brk": 10}).status_code == 400   # 자율도 같은 선택지
    assert reg("R3", {"start": "09:00", "end": "19:00", "brk": 60}).json()["target"] == 40        # 외근직은 기준 직군(일반 근무 40h)을 따름
    r4 = reg("R4", {"target": 35}).json()
    assert r4["type"] == "free" and r4["target"] == 35 and (r4["start"], r4["end"]) == ("00:00", "24:00") and r4["brk"] in (30, 60, 90, 120)   # 자율: 주간 시간 + 자율 휴게
    assert reg("R4", {"target": 52}).status_code == 422 and reg("R4", {"target": 0}).status_code == 422
    assert reg("R4", {"start": "10:00", "brk": 30}).json()["target"] == 35                  # 자율은 시각·휴게 입력이 무시됨
    assert reg("R4", {"type": "fixed"}).json()["start"] == "09:00"                           # 다른 제도로 바꾸면 기본 시각이 채워짐
    ls = client.get("/admin/leave-status", headers=own).json()["rows"]
    assert all("uses" in x for x in ls)


def test_regime_times_must_be_15_minute_units(client, auth):
    own = auth("u_owner")
    assert client.patch("/admin/regimes/R1", json={"start": "09:10"}, headers=own).status_code == 400
    assert client.patch("/admin/regimes/R1", json={"start": "09:15", "brkAt": "11:45"}, headers=own).status_code == 200


def test_exactly_52_hours_is_rejected_like_free_regime(client, auth):
    own = auth("u_owner")
    r = client.patch("/admin/regimes/R1", json={"start": "08:00", "end": "19:00", "brk": 36}, headers=own)   # (11h-36분)×5 = 52h
    assert r.status_code == 422 and "52시간 이상" in r.json()["error"]["message"]
    assert client.patch("/admin/regimes/R1", json={"start": "08:00", "end": "19:00", "brk": 45}, headers=own).status_code == 200   # 51.25h


def test_fiscal_basis_has_no_gap_and_no_double_grant():
    r = al.merged({"accrualFrom": "2025-01-01", "basis": "fiscal", "fiscalStart": "01-01"})
    a = [x for x in al.candidates("2025-06-01", "2029-03-01", r) if x["kind"] == "annual"]
    dates = [x["date"] for x in a]
    assert dates[0] == "2026-06-01"                                                  # 1년 도달 시점
    assert all(al.add_years(p, 1) <= q for p, q in zip(dates, dates[1:]))            # 직전 부여 뒤 1년 이상
    assert all(q[5:] == "01-01" for q in dates[1:])                                  # 이후는 회계연도 시작일


def test_server_scheduler_run_is_idempotent(client, auth, ctx):
    from app.jobs import scheduler
    first = scheduler.run_once(ctx)
    assert first["leave_accrual"] >= 0 and first["auto_settle"] != "실패"
    assert scheduler.run_once(ctx)["leave_accrual"] == 0                          # 두 번째는 새로 만들 것이 없다(멱등)
