"""v5.8 표준 근로계약서·프리랜서 계약서와 근태 기반 일급·주급·월급·년급.
데모(오늘 2026-11-27 금): 오지원 u_fm(전사 관리자, 재무팀 o7, 시급 18,000) 11/16~20 09:00~18:00, 11/21(토) 09:00~15:00 출퇴근, 11/23~26 기록 없음.
김서연 u_me(직원, o4 ⊂ 이한솔 u_tl 담당 o2), 이한솔 u_tl(조직 관리자), 한대표 u_owner(소유자)."""
from app.services import chat_actions as CA
from app.services import pay_service as PS

EMP = {"name": "(주)워크허브", "ceo": "한대표", "addr": "서울 영등포구", "phone": "02-000-0000"}


def labor(uid="u_fm", name="오지원", basis="month", amount=3_000_000, start="2026-11-01", **pay):
    return {"kind": "labor", "uid": uid, "form": {
        "employer": EMP, "worker": {"name": name, "addr": "서울", "phone": "010-0000-0000"}, "period": {"open_end": True, "start": start},
        "place": "본사", "job": "재무", "hours": {"start": "09:00", "end": "18:00", "brk_from": "12:00", "brk_to": "13:00"},
        "work_days": [1, 2, 3, 4, 5], "weekly_off": 0, "pay": {"basis": basis, "amount": amount, **pay}, "payday": {"cycle": "month", "day": "10"},
        "pay_method": "account", "insurance": {"emp": True}}}


def make(client, auth, body, who="u_owner", issue=True):
    h = auth(who)
    r = client.post("/contracts", json={**body, "confirm": True}, headers=h)
    assert r.status_code == 200, r.text
    c = r.json()["contract"]
    if issue:
        r = client.post(f"/contracts/{c['id']}/issue", json={"confirm": True}, headers=h)
        assert r.status_code == 200, r.text
        c = r.json()["contract"]
    return c


def pay(client, h, unit="month", date="2026-11-27", **q):
    r = client.get("/pay", params={"unit": unit, "date": date, **q}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def test_write_permissions_and_preview_saves_nothing(client, auth, ctx):
    for who in ("u_me", "u_tl"):
        assert client.post("/contracts", json={**labor(), "confirm": True}, headers=auth(who)).status_code == 403
        assert client.get("/contracts/prefill", params={"kind": "labor", "uid": "u_fm"}, headers=auth(who)).status_code == 403
    r = client.post("/contracts", json=labor(), headers=auth("u_owner")).json()
    assert r["saved"] is False and r["preview"]["status"] == "작성 중" and ctx.repo.find("contracts") == []
    c = make(client, auth, labor(), who="u_fm", issue=False)              # 전사 관리자도 쓴다
    assert c["status"] == "작성 중"
    assert client.post(f"/contracts/{c['id']}/issue", json={"confirm": True}, headers=auth("u_tl")).status_code == 403
    assert [a["what"] for a in ctx.repo.find("audit") if "계약" in a["what"]] == ["계약서 작성"]


def test_prefill_from_hr_does_not_change_hr(client, auth, ctx):
    before = dict(ctx.repo.get("users", "u_me")["hr"])
    f = client.get("/contracts/prefill", params={"kind": "labor", "uid": "u_me"}, headers=auth("u_owner")).json()["form"]
    assert f["worker"]["name"] == "김서연" and f["hire"] == "2022-02-01" and f["period"] == {"open_end": True, "start": "2022-02-01", "end": ""}
    assert f["place"] == "본사" and f["hours"] == {"start": "10:00", "end": "19:00", "brk_from": "13:00", "brk_to": "14:00"}   # 근로제도(시차)
    assert f["daily_min"] == 480 and f["pay"]["amount"] is None
    make(client, auth, {"kind": "labor", "uid": "u_me", "form": {**f, "employer": EMP, "pay": {"basis": "month", "amount": 2_800_000}}}, issue=False)
    assert ctx.repo.get("users", "u_me")["hr"] == before                  # 인사정보·시급은 그대로
    assert client.get("/contracts/employer", headers=auth("u_owner")).json()["employer"]["name"] == "(주)워크허브"   # 사업주 정보 다음에 다시 씀
    free = client.get("/contracts/prefill", params={"kind": "free"}, headers=auth("u_owner")).json()["form"]
    assert "제6조(비밀유지)" in free["clauses"] and free["employer"]["ceo"] == "한대표"


def test_doc_moel_wording_and_open_end(client, auth):
    c = make(client, auth, labor(), issue=False)
    d = c["doc"]
    assert d["title"] == "표준근로계약서" and "(이하 “사업주”라 함)과(와) 오지원" in d["preamble"]
    heads = [x["h"] for x in d["items"]]
    assert heads[0] == "1. 근로계약기간" and heads[-1] == "11. 기타" and len(heads) == 11
    lines = {x["h"]: x["lines"] for x in d["items"]}
    assert lines["1. 근로계약기간"][0] == "2026-11-01부터 (근로개시일)"
    assert lines["7. 연차유급휴가"] == ["연차유급휴가는 근로기준법에서 정하는 바에 따라 부여함"]
    assert lines["11. 기타"] == ["이 계약에 정함이 없는 사항은 근로기준법령에 의함"]
    assert lines["6. 임금"][0] == "월급 : 3,000,000원"
    assert "본인 확인" not in str(d) and c["ack_note"].endswith("법적 전자서명이 아닙니다.")


def test_view_scope_draft_hidden_ack_and_audit(client, auth, ctx):
    c = make(client, auth, labor("u_me", "김서연", amount=2_800_000), issue=False)
    assert client.get(f"/contracts/{c['id']}", headers=auth("u_me")).status_code == 404        # 작성 중은 본인에게 보이지 않는다
    assert client.get("/me/contracts", headers=auth("u_me")).json()["rows"] == []
    assert client.get("/contracts", headers=auth("u_tl")).json()["rows"] == []
    client.post(f"/contracts/{c['id']}/issue", json={"confirm": True}, headers=auth("u_owner"))
    assert [r["id"] for r in client.get("/contracts", headers=auth("u_tl")).json()["rows"]] == [c["id"]]   # 조직 관리자: 담당 조직
    fm = make(client, auth, labor())
    assert client.get(f"/contracts/{fm['id']}", headers=auth("u_tl")).status_code == 404       # 담당 밖
    assert client.get(f"/contracts/{fm['id']}", headers=auth("u_me")).status_code == 404       # 남의 것
    assert client.get("/contracts", headers=auth("u_me")).status_code == 403
    assert client.post(f"/contracts/{c['id']}/ack", json={"confirm": True}, headers=auth("u_tl")).status_code == 403
    p = client.post(f"/contracts/{c['id']}/ack", json={}, headers=auth("u_me")).json()
    assert p["saved"] is False and ctx.repo.get("contracts", c["id"])["status"] == "교부"
    v = client.post(f"/contracts/{c['id']}/ack", json={"confirm": True}, headers=auth("u_me")).json()["contract"]
    assert v["status"] == "본인 확인" and v["ack_by"] == "u_me" and v["ack_at"]
    assert client.put(f"/contracts/{c['id']}", json={"form": labor()["form"], "confirm": True}, headers=auth("u_owner")).status_code == 409
    whats = [a["what"] for a in ctx.repo.find("audit") if "계약" in a["what"]]
    assert whats.count("계약서 작성") == 2 and whats.count("계약서 교부") == 2 and "계약서 본인 확인" in whats


def test_amend_keeps_history_and_day_contract(client, auth, ctx):
    old = make(client, auth, labor(basis="day", amount=100_000))
    h = auth("u_owner")
    n = client.post(f"/contracts/{old['id']}/amend", json={"confirm": True}, headers=h).json()["contract"]
    assert n["status"] == "작성 중" and n["prev_id"] == old["id"] and n["start"] == "2026-11-27"
    f = {**n["form"], "period": {"open_end": True, "start": "2026-11-20"}, "pay": {"basis": "day", "amount": 200_000}}
    client.put(f"/contracts/{n['id']}", json={"form": f, "confirm": True}, headers=h)
    v = client.post(f"/contracts/{n['id']}/issue", json={"confirm": True}, headers=h).json()["contract"]
    assert v["history"][0]["id"] == old["id"] and ctx.repo.get("contracts", old["id"])["form"]["pay"]["amount"] == 100_000
    w = pay(client, h, "week", "2026-11-16", uid="u_fm")
    amt = {r["day"]: r["amount"] for r in w["rows"]}
    assert amt["2026-11-19"] == 100_000 and amt["2026-11-20"] == 200_000 and amt["2026-11-21"] == 200_000   # 날마다 그날 계약
    assert w["total"] == 4 * 100_000 + 2 * 200_000 == sum(r["amount"] for r in w["rows"] if r["amount"])


def test_month_absence_needs_admin_decision(client, auth, ctx):
    make(client, auth, labor())
    h = auth("u_owner")
    m = pay(client, h, uid="u_fm")
    assert m["total"] == 3_000_000 and m["absent"] == 0 and m["absent_wait"] == 14       # 11/2~13·23~26: 확인 전에는 빼지 않는다
    st = {r["day"]: r["absent_state"] for r in m["rows"]}
    assert st["2026-11-23"] == "결근 확인 필요" and st["2026-11-16"] is None and st["2026-11-27"] is None
    assert next(r for r in m["rows"] if r["day"] == "2026-11-30")["planned"] is True
    body = {"uid": "u_fm", "day": "2026-11-23", "decision": "반영"}
    assert client.post("/admin/pay/absence", json={**body, "confirm": True}, headers=auth("u_tl")).status_code == 403   # 조직 관리자는 조회만
    pv = client.post("/admin/pay/absence", json=body, headers=h).json()
    assert pv["saved"] is False and ctx.repo.find("absence_marks") == []
    client.post("/admin/pay/absence", json={**body, "confirm": True}, headers=h)
    m = pay(client, h, uid="u_fm")
    assert m["absent"] == 1 and m["total"] == round(3_000_000 * (21 - 1) / 21) == 2_857_143
    b = m["basis"][0]
    assert b["sched"] == 21 * 480 and b["recog"] == 20 * 480 and b["amount"] == m["total"]
    client.post("/admin/pay/absence", json={**body, "decision": "제외", "confirm": True}, headers=h)
    assert pay(client, h, uid="u_fm")["total"] == 3_000_000
    assert client.post("/admin/pay/absence", json={**body, "day": "2026-11-16", "confirm": True}, headers=h).status_code == 409   # 근무한 날
    assert [a["note"] for a in ctx.repo.find("audit") if a["what"] == "결근 확인"] == ["2026-11-23 · 결근 반영", "2026-11-23 · 결근 제외"]


def test_leave_counts_as_recognized(client, auth, ctx):
    make(client, auth, labor(basis="week", amount=500_000))
    ctx.repo.add("leaves", {"uid": "u_fm", "date": "2026-11-23", "type": "연차", "unit": "day", "hours": 8, "status": "승인"}, prefix="lv_")
    ctx.repo.add("leaves", {"uid": "u_fm", "date": "2026-11-24", "type": "보상휴가", "unit": "am", "hours": 4, "status": "승인"}, prefix="lv_")
    h = auth("u_owner")
    for d in ("2026-11-24", "2026-11-25", "2026-11-26"):
        client.post("/admin/pay/absence", json={"uid": "u_fm", "day": d, "decision": "반영", "confirm": True}, headers=h)
    w = pay(client, h, "week", "2026-11-23", uid="u_fm")
    r = {x["day"]: x for x in w["rows"]}
    assert r["2026-11-23"]["absent_state"] is None and r["2026-11-23"]["recog"] == 480
    assert r["2026-11-24"]["absent_state"] is None and r["2026-11-24"]["recog"] == 240     # 반차 = 절반 인정(결근 후보 아님)
    assert w["absent"] == 2 and w["total"] == round(500_000 * (480 + 240 + 480) / (5 * 480)) == 250_000   # 25·26 결근, 27 오늘 예정


def test_hour_basis_uses_hr_wage_and_min_wage_label(client, auth, ctx):
    make(client, auth, labor(basis="hour", amount=None))
    w = pay(client, auth("u_owner"), "week", "2026-11-16", uid="u_fm")
    net = sum(r["net"] for r in w["rows"])
    assert w["total"] == round(net / 60 * 18_000) and w["min_wage"] is False
    assert {r["note"] for r in w["rows"]} == {"인사정보 시급"}
    ctx.repo.update("users", "u_fm", {"hr": {**ctx.repo.get("users", "u_fm")["hr"], "wage": 0}})
    w2 = pay(client, auth("u_owner"), "week", "2026-11-16", uid="u_fm")
    assert w2["min_wage"] is True and w2["total"] < w["total"]


def test_year_divisor_extras_and_issue_check(client, auth):
    h = auth("u_owner")
    c = make(client, auth, labor(basis="year", amount=42_000_000, divisor=14), issue=False)
    r = client.post(f"/contracts/{c['id']}/issue", json={"confirm": True}, headers=h)
    assert r.status_code == 422 and "12 초과분" in r.text
    f = {**c["form"], "pay": {"basis": "year", "amount": 42_000_000, "divisor": 14, "plan": [{"month": 6, "parts": 1}, {"month": 12, "parts": 1}],
                              "note": "6월·12월 급여일에 함께 지급"}}
    v = client.put(f"/contracts/{c['id']}", json={"form": f, "confirm": True}, headers=h).json()["contract"]
    six = next(x for x in v["doc"]["items"] if x["h"] == "6. 임금")["lines"]
    assert "  · 년급 42,000,000원을 14회로 나누어 매월 1회분(약 3,000,000원)을 지급" in six
    assert any("6월 1회분, 12월 1회분에 추가 지급 — 6월·12월 급여일에 함께 지급" in x for x in six)
    client.post(f"/contracts/{c['id']}/issue", json={"confirm": True}, headers=h)
    nov, dec = pay(client, h, uid="u_fm"), pay(client, h, date="2026-12-10", uid="u_fm")
    assert nov["total"] == 3_000_000 and nov["extras"] == []
    assert dec["base"] == 3_000_000 and dec["extras"][0]["amount"] == 3_000_000 and dec["total"] == 6_000_000
    y = pay(client, h, "year", uid="u_fm")
    assert y["total"] == 9_000_000 and [m["amount"] for m in y["rows"]] == [3_000_000, 6_000_000]
    s = client.get("/pay/summary", params={"uid": "u_fm"}, headers=h).json()
    assert [x["label"] for x in s["cards"]] == ["오늘", "이번 주", "이번 달", "올해"] and s["cards"][3]["amount"] == 9_000_000
    assert client.post("/contracts", json={**labor(basis="year", amount=1, divisor=30), "confirm": True}, headers=h).status_code == 400


def test_no_contract_and_pay_scope(client, auth):
    assert pay(client, auth("u_me"))["message"] == "계약서 없음"
    assert client.get("/pay", params={"uid": "u_fm"}, headers=auth("u_me")).status_code == 403
    assert client.get("/pay", params={"uid": "u_fm"}, headers=auth("u_tl")).status_code == 403
    assert pay(client, auth("u_tl"), uid="u_me")["no_contract"] is True
    make(client, auth, labor("u_me", "김서연", amount=2_800_000))
    rows = client.get("/admin/pay/list", headers=auth("u_tl")).json()["rows"]
    assert {r["uid"] for r in rows} <= {"u_tl", "u_me", "u_jh"} and next(r for r in rows if r["uid"] == "u_me")["total"] == 2_800_000
    assert client.get("/admin/pay/list", headers=auth("u_me")).status_code == 403


def test_ot_separate_pending_before_close(client, auth):
    make(client, auth, labor("u_me", "김서연", amount=2_800_000))
    m = pay(client, auth("u_me"))
    assert m["ot"]["mode"] in ("pay", "comp")
    assert "2026-11-16" in [p["mon"] for p in m["ot"]["pending"]]           # 마감 전 주: 금액 없이 '마감 전'
    assert m["total"] == 2_800_000                                            # 기본급에 초과근무를 더하지 않는다


def test_external_freelancer_lump_and_field_records(client, auth, ctx):
    h = auth("u_owner")
    free = {"employer": EMP, "scope": "회계 시스템 점검", "period": {"start": "2026-11-01", "end": "2026-12-31"},
            "place": {"mode": "비상주"}, "pay": {"basis": "hour", "amount": 50_000}, "withhold": {"target": True}}
    assert client.post("/contracts", json={"kind": "free", "form": free, "confirm": True}, headers=h).status_code == 422    # 이름 없음
    c = make(client, auth, {"kind": "free", "ext": {"name": "정외부", "phone": "010-1111-2222"}, "form": free})
    assert c["external"] and c["uid"] is None and ctx.repo.find("users", {"name": "정외부"}) == []     # 계정을 만들지 않는다
    m = pay(client, h, contract=c["id"])
    assert m["att_none"] is True and m["total"] is None                                       # 0원이라 하지 않는다
    body = {"day": "2026-11-24", "t_in": "10:00", "t_out": "15:00", "brk": 60, "place": "고객사"}
    assert client.post(f"/contracts/{c['id']}/ext-work", json={**body, "confirm": True}, headers=auth("u_tl")).status_code == 403
    assert client.post(f"/contracts/{c['id']}/ext-work", json=body, headers=h).json()["saved"] is False and ctx.repo.find("ext_work") == []
    client.post(f"/contracts/{c['id']}/ext-work", json={**body, "confirm": True}, headers=h)
    assert client.post(f"/contracts/{c['id']}/ext-work", json={**body, "t_in": "14:00", "t_out": "16:00", "brk": 0, "confirm": True}, headers=h).status_code == 409
    assert client.post(f"/contracts/{c['id']}/ext-work", json={**body, "day": "2026-12-01", "confirm": True}, headers=h).status_code == 400
    m = pay(client, h, contract=c["id"])
    r = next(x for x in m["rows"] if x["day"] == "2026-11-24")
    assert m["att_none"] is False and r["field"] and r["net"] == 240 and m["total"] == 200_000
    assert "외부 인력 외근 기록" in [a["what"] for a in ctx.repo.find("audit")]
    lump = make(client, auth, {"kind": "free", "ext": {"name": "최건별"}, "form": {**free, "pay": {"basis": "lump", "amount": 5_000_000}}})
    lm = pay(client, h, contract=lump["id"])
    assert lm["lump"][0]["amount"] == 5_000_000
    ext = [r for r in client.get("/admin/pay/list", headers=h).json()["rows"] if r.get("external")]
    assert {r["who"] for r in ext} == {"정외부", "최건별"}
    assert all(not r.get("external") for r in client.get("/admin/pay/list", headers=auth("u_tl")).json()["rows"])


def test_myai_contract_ack_card(client, auth, ctx):
    assert CA.detect("내 근로계약서 확인해 줘") == "contract_ack" and CA.detect("PJT 계약서 올려 줘") != "contract_ack"
    me = ctx.repo.get("users", "u_me")
    assert "교부받은 계약서가 없습니다" in CA.resolve(ctx, me, {"kind": "contract_ack"}, "2026-11-27")["none"]
    c = make(client, auth, labor("u_me", "김서연", amount=2_800_000))
    a = CA.resolve(ctx, me, {}, "2026-11-27", "내 계약서 내용 보여줘")["action"]
    assert a["kind"] == "contract_ack" and a["items"][0]["id"] == c["id"] and "월급 2,800,000원" in a["say"] and "전자서명" in a["note"]
    assert ctx.repo.get("contracts", c["id"])["status"] == "교부"                                # 카드만, 기록은 [내용 확인] 뒤
    client.post(f"/contracts/{c['id']}/ack", json={"confirm": True}, headers=auth("u_me"))
    done = CA.resolve(ctx, me, {"kind": "contract_ack"}, "2026-11-27")["none"]
    assert "본인 확인" in done and "2,800,000" in done


def test_end_and_absence_outside_contract(client, auth, ctx):
    c = make(client, auth, labor(start="2026-11-16"))
    h = auth("u_owner")
    client.post(f"/contracts/{c['id']}/end", json={"date": "2026-11-20", "reason": "계약 변경", "confirm": True}, headers=h)
    m = pay(client, h, uid="u_fm")
    assert {r["day"] for r in m["rows"]} == {f"2026-11-{d}" for d in range(16, 21)} and m["in_contract_days"] == 5
    assert m["total"] == round(3_000_000 * 5 / 21) == 714_286 and m["absent_wait"] == 0      # 계약 기간 몫만 · 기간 밖 11/2~13 은 결근 후보도 아니다
    assert m["basis"][0]["sched"] == 21 * 480 and m["basis"][0]["in_sched"] == 5 * 480
    assert PS.period("week", "2026-11-27") == ("2026-11-23", "2026-11-29")


# ---------- v5.8a 변경 계약 종료·만료 뒤 이전 계약으로 돌아가지 않음 ----------
def _amend(client, auth, cid, start, amount, basis="month", issue=True, end=None, **pay):
    h = auth("u_owner")
    n = client.post(f"/contracts/{cid}/amend", json={"confirm": True}, headers=h).json()["contract"]
    per = {"open_end": end is None, "start": start, "end": end or ""}
    f = {**n["form"], "period": per, "pay": {"basis": basis, "amount": amount, **pay}}
    assert client.put(f"/contracts/{n['id']}", json={"form": f, "confirm": True}, headers=h).status_code == 200
    if issue:
        r = client.post(f"/contracts/{n['id']}/issue", json={"confirm": True}, headers=h)
        assert r.status_code == 200, r.text
    return n["id"]


def _end(client, auth, cid, day):
    r = client.post(f"/contracts/{cid}/end", json={"date": day, "reason": "퇴사", "confirm": True}, headers=auth("u_owner"))
    assert r.status_code == 200, r.text


def test_amend_end_does_not_revert_to_previous(client, auth):
    old = make(client, auth, labor())
    new = _amend(client, auth, old["id"], "2026-11-16", 3_500_000)
    _end(client, auth, new, "2026-11-20")
    h = auth("u_owner")
    m = pay(client, h, uid="u_fm")
    amt = {r["day"]: r["amount"] for r in m["rows"]}
    assert amt["2026-11-13"] == 142_857 and amt["2026-11-16"] == 166_667 and amt["2026-11-20"] == 166_667   # 11/20 까지는 그대로
    assert not any(d > "2026-11-20" for d in amt)                                                           # 11/21 이후 이전 계약 없음
    assert m["total"] == round(3_000_000 * 10 / 21 + 3_500_000 * 5 / 21) == 2_261_905
    dec = pay(client, h, date="2026-12-10", uid="u_fm")
    assert dec["no_contract"] is True and dec["message"] == "계약서 없음"
    s = client.get("/pay/summary", params={"uid": "u_fm"}, headers=h).json()
    today = s["cards"][0]
    assert today["amount"] is None and today["in_contract"] is False
    row = next(r for r in client.get("/admin/pay/list", params={"date": "2026-12-10"}, headers=h).json()["rows"] if r["uid"] == "u_fm")
    assert row["no_contract"] is True
    assert client.post("/admin/pay/absence", json={"uid": "u_fm", "day": "2026-11-23", "decision": "반영", "confirm": True}, headers=h).status_code == 409


def test_amend_expired_end_date_and_double_amend(client, auth):
    old = make(client, auth, labor())
    _amend(client, auth, old["id"], "2026-11-16", 3_500_000, end="2026-11-20")           # 변경 계약에 적힌 종료일이 지남
    m = pay(client, auth("u_owner"), uid="u_fm")
    assert m["total"] == 2_261_905 and not any(r["day"] > "2026-11-20" for r in m["rows"])


def test_double_amend_end_last(client, auth):
    old = make(client, auth, labor())
    a1 = _amend(client, auth, old["id"], "2026-11-09", 3_300_000)
    a2 = _amend(client, auth, a1, "2026-11-16", 3_500_000)
    _end(client, auth, a2, "2026-11-20")
    m = pay(client, auth("u_owner"), uid="u_fm")
    amt = {r["day"]: r["amount"] for r in m["rows"]}
    assert amt["2026-11-06"] == 142_857 and amt["2026-11-09"] == round(3_300_000 / 21) and amt["2026-11-16"] == 166_667
    assert not any(d > "2026-11-20" for d in amt)
    assert m["total"] == round((3_000_000 * 5 + 3_300_000 * 5 + 3_500_000 * 5) / 21)


def test_draft_or_future_amend_keeps_previous(client, auth):
    old = make(client, auth, labor())
    _amend(client, auth, old["id"], "2026-11-16", 3_500_000, issue=False)                  # 작성 중 변경 계약
    h = auth("u_owner")
    assert pay(client, h, uid="u_fm")["total"] == 3_000_000


def test_future_start_amend_previous_until_day_before(client, auth):
    old = make(client, auth, labor())
    _amend(client, auth, old["id"], "2026-12-15", 3_500_000)                               # 미래 시작일로 교부
    h = auth("u_owner")
    assert pay(client, h, uid="u_fm")["total"] == 3_000_000
    dec = {r["day"]: r["amount"] for r in pay(client, h, date="2026-12-10", uid="u_fm")["rows"]}
    assert dec["2026-12-14"] == round(3_000_000 / 22) and dec["2026-12-15"] == round(3_500_000 / 22)   # 12월 소정 22일(12/25 휴일)


def test_new_separate_contract_after_end(client, auth):
    old = make(client, auth, labor())
    new = _amend(client, auth, old["id"], "2026-11-16", 3_500_000)
    _end(client, auth, new, "2026-11-20")
    make(client, auth, labor(basis="day", amount=100_000, start="2026-11-25"))              # 처음부터 새로 작성한 별도 계약
    w = pay(client, auth("u_owner"), "week", "2026-11-23", uid="u_fm")
    amt = {r["day"]: r["amount"] for r in w["rows"]}
    assert "2026-11-23" not in amt and "2026-11-24" not in amt and amt["2026-11-25"] == 0      # 근무 없는 날은 일급 0(새 계약 기준)
    assert all(r["basis"] == "day" for r in w["rows"])


def test_external_amend_end_no_revert(client, auth, ctx):
    h = auth("u_owner")
    free = {"employer": EMP, "scope": "점검", "period": {"start": "2026-11-01", "end": "2026-12-31"}, "pay": {"basis": "hour", "amount": 50_000}}
    c = make(client, auth, {"kind": "free", "ext": {"name": "정외부"}, "form": free})
    n = client.post(f"/contracts/{c['id']}/amend", json={"confirm": True}, headers=h).json()["contract"]
    client.put(f"/contracts/{n['id']}", json={"form": {**n["form"], "period": {"start": "2026-11-16", "end": "2026-12-31"}, "pay": {"basis": "hour", "amount": 60_000}}, "confirm": True}, headers=h)
    client.post(f"/contracts/{n['id']}/issue", json={"confirm": True}, headers=h)
    _end(client, auth, n["id"], "2026-11-20")
    body = {"t_in": "10:00", "t_out": "12:00", "brk": 0, "confirm": True}
    assert client.post(f"/contracts/{c['id']}/ext-work", json={**body, "day": "2026-11-10"}, headers=h).status_code == 200
    assert client.post(f"/contracts/{c['id']}/ext-work", json={**body, "day": "2026-11-18"}, headers=h).status_code == 200
    assert client.post(f"/contracts/{c['id']}/ext-work", json={**body, "day": "2026-11-24"}, headers=h).status_code == 400   # 종료 뒤: 계약 기간 밖
    m = pay(client, h, contract=c["id"])
    assert m["total"] == 2 * 50_000 + 2 * 60_000 and not any(r["day"] > "2026-11-20" for r in m["rows"])
    assert pay(client, h, date="2026-12-10", contract=c["id"])["no_contract"] is True
