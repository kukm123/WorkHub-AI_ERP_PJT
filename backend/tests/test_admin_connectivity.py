"""설정 > 관리 탭 연결성 점검: 한 탭에서 바꾼 것이 연결된 다른 탭·직원 화면에 그대로 반영되는가.
가입 신청 → 직원·인사정보 → 근태 확인 → 근태 현황·마감 → 조직·근로제도 → 사업장·거래처 → 연차 관리 → 초과·보상 규칙.
"""
from tests.conftest import BUSAN, HQ, samples

HR = {"empNo": "E-0101", "dept": "개발1팀", "rank": "사원", "hire": "2026-10-01", "org": "o4", "site": "s1"}


def names(rows):
    return {r["name"] for r in rows}


def test_signup_to_staff_and_every_connected_tab(client, auth):
    own, adm = auth("u_owner"), auth("u_fm")

    # 1) 가입 신청: 대기 목록·배지 → 승인(인사정보 필수) → 활성 직원
    pend = client.get("/admin/users", params={"status": "pending"}, headers=adm).json()
    assert {"윤서준", "장하린"} <= names(pend)
    assert client.post("/admin/users/u_new1/approve", headers=adm, json={"hr": {**HR, "org": ""}}).status_code == 400   # 소속 조직 없으면 거절
    r = client.post("/admin/users/u_new1/approve", headers=adm, json={"hr": HR})
    assert r.status_code == 200 and r.json()["status"] == "active"
    assert "윤서준" not in names(client.get("/admin/users", params={"status": "pending"}, headers=adm).json())

    # 2) 직원·인사정보: 목록에 경로·근무지와 함께 나타남, 본인 화면도 활성
    staff = {u["name"]: u for u in client.get("/admin/users", headers=adm).json()}
    assert staff["윤서준"]["org_path"] == "개발본부 › 개발1팀 › 백엔드파트" and staff["윤서준"]["hr"]["site"] == "s1"
    me = auth("u_new1")
    assert client.get("/attendance/day", headers=me).json()["regime"]["name"] == "시차 근무"       # 백엔드파트 설정 상속
    # 조직도(조직·근로제도)에도 소속·인원으로 반영
    orgs = {o["name"]: o for o in client.get("/admin/settings", headers=adm).json()["orgs"]}
    assert "윤서준" in orgs["백엔드파트"]["members"] and orgs["개발본부"]["stat"]["total"] == 4
    # 연차 관리·근태 현황에도 새 직원 행
    assert "윤서준" in names(client.get("/admin/leave-status", headers=adm).json()["rows"])
    assert "윤서준" in names(client.get("/admin/weeks", params={"mon": "2026-11-16"}, headers=adm).json()["rows"])
    # 인사정보에서 조직을 옮기면(프론트파트=자율) 근로제도·조직도가 함께 바뀜
    assert client.put("/admin/users/u_new1/hr", headers=adm, json={"hr": {**HR, "org": "o5"}}).status_code == 200
    assert client.get("/attendance/day", headers=me).json()["regime"]["type"] == "free"
    orgs = {o["name"]: o for o in client.get("/admin/settings", headers=adm).json()["orgs"]}
    assert "윤서준" in orgs["프론트파트"]["members"] and "윤서준" not in orgs["백엔드파트"]["members"]

    # 3) 근태 확인: 직출근 → 확인 대기 목록·배지 → 확정
    assert client.put("/admin/users/u_new1/hr", headers=adm, json={"hr": HR}).status_code == 200
    p = client.post("/attendance/punch", headers=me, json={"kind": "dirIn", "samples": BUSAN}).json()
    q = client.get("/admin/attendance/pending", headers=adm).json()
    assert any(x["id"] == p["id"] and x["name"] == "윤서준" for x in q["pending"])
    assert client.post(f"/admin/attendance/{p['id']}/confirm", headers=adm).json()["status"] == "확정"
    assert not any(x["id"] == p["id"] for x in client.get("/admin/attendance/pending", headers=adm).json()["pending"])
    # 초과근무 신청 → 근태 확인 → 승인 → 직원 화면 상태
    ot = client.post("/ot-requests", headers=me, json={"date": "2026-11-27", "start": "19:00", "end": "21:00", "reason": "배포"}).json()
    assert any(x["id"] == ot["id"] for x in client.get("/admin/attendance/pending", headers=adm).json()["ot_requests"])
    client.post(f"/admin/ot-requests/{ot['id']}/approve", headers=adm)
    assert client.get("/ot-requests", headers=me).json()[0]["status"] == "승인"

    # 4) 근태 현황·마감: 지난주 마감 → 보상휴가 적립이 직원 잔여·관리자 잔여 현황에 반영
    before = client.get("/leaves/balance", headers=auth("u_me")).json()["comp_balance"]
    w = next(x for x in client.get("/admin/weeks", params={"mon": "2026-11-16"}, headers=adm).json()["rows"] if x["uid"] == "u_me")
    assert w["ot_min"] > 0 and not w["closed"]
    client.post("/admin/weeks/u_me/close", params={"mon": "2026-11-16"}, headers=adm)
    after = client.get("/leaves/balance", headers=auth("u_me")).json()["comp_balance"]
    assert after > before and after * 4 == int(after * 4)                                         # 15분(0.25h) 단위 적립
    bal = next(x for x in client.get("/admin/leave-balances", headers=adm).json()["rows"] if x["uid"] == "u_me")
    assert bal["comp"] == after
    assert next(x for x in client.get("/admin/weeks", params={"mon": "2026-11-16"}, headers=adm).json()["rows"] if x["uid"] == "u_me")["closed"]

    # 5) 조직·근로제도: 근로제도 시간 변경 → 직원 주간 소정시간, 조직장 지정 → 조직도
    sched0 = client.get("/attendance/week", params={"mon": "2026-11-23"}, headers=me).json()["sched"]
    assert client.patch("/admin/regimes/R2", headers=own, json={"end": "18:00"}).json()["target"] == 35   # (18-10-1h)×5
    assert client.get("/attendance/week", params={"mon": "2026-11-23"}, headers=me).json()["sched"] < sched0
    client.patch("/admin/regimes/R2", headers=own, json={"end": "19:00"})
    client.patch("/admin/orgs/o4", headers=own, json={"head": "u_new1"})
    assert {o["id"]: o for o in client.get("/admin/settings", headers=adm).json()["orgs"]}["o4"]["head_info"]["name"] == "윤서준"
    assert client.patch("/admin/regimes/R2", headers=adm, json={"end": "18:00"}).status_code == 403   # 전사 관리자는 조회만

    # 6) 사업장·거래처: 반경 변경 → 출근 판정, 거래처 추가 → 위치 이름·외근 기록
    near = samples(37.5351 + 0.004, 126.9028)                                                  # 본사에서 약 450m
    assert client.post("/attendance/locate", headers=me, json={"samples": near}).json()["own_site"]["inside"] is False
    assert client.patch("/admin/sites/s1", headers=own, json={"r": 600}).status_code == 200
    assert client.post("/attendance/locate", headers=me, json={"samples": near}).json()["own_site"]["inside"] is True
    client.patch("/admin/sites/s1", headers=own, json={"r": 300})
    c = client.post("/admin/clients", headers=adm, json={"name": "부산 고객사", "lat": 35.1796, "lng": 129.0756, "r": 300})
    assert c.status_code == 200
    loc = client.post("/attendance/locate", headers=me, json={"samples": BUSAN}).json()
    assert loc["place"] == {"type": "client", "name": "부산 고객사", "dist": loc["place"]["dist"]}
    assert client.post("/attendance/punch", headers=me, json={"kind": "field", "samples": BUSAN}).json()["client"] == "부산 고객사"

    # 7) 연차 관리: 조정 → 직원 잔여·관리자 현황, 감사 로그
    a0 = client.get("/leaves/balance", headers=auth("u_me")).json()["annual_left"]
    client.post("/admin/leave-ledger/adjust", headers=adm, json={"uid": "u_me", "days": 2, "reason": "포상"})
    assert client.get("/leaves/balance", headers=auth("u_me")).json()["annual_left"] == a0 + 2
    assert next(x for x in client.get("/admin/leave-status", headers=adm).json()["rows"] if x["uid"] == "u_me")["balance"] == a0 + 2
    assert any(x["what"] == "연차 조정" for x in client.get("/admin/audit", headers=adm).json())
    # 연차 사용 → 연차 관리의 최근 3년 사용 내역
    lv = client.post("/leaves", headers=auth("u_me"), json={"date": "2026-12-01", "type": "연차", "hours": 8})
    assert lv.json()["status"] == "대기"
    assert client.post(f"/admin/leaves/{lv.json()['id']}/approve", headers=adm).status_code == 200
    uses = next(x for x in client.get("/admin/leave-status", params={"on": "2026-12-02"}, headers=adm).json()["rows"] if x["uid"] == "u_me")["uses"]
    assert {"date": "2026-12-01", "days": 1} in uses

    # 8) 초과·보상 규칙: 주 초과 기준 변경 → 직원 주간 초과 기준·초과 시간
    w0 = client.get("/attendance/week", params={"mon": "2026-11-23"}, headers=auth("u_jh")).json()
    assert client.put("/admin/rules", headers=own, json={"thr": 45}).status_code == 200
    w1 = client.get("/attendance/week", params={"mon": "2026-11-23"}, headers=auth("u_jh")).json()
    assert w1["threshold_min"] == 45 * 60 and w1["threshold_min"] != w0["threshold_min"]
    assert client.put("/admin/rules", headers=adm, json={"thr": 40}).status_code == 403


def test_reject_signup_flow_and_badge_counts(client, auth):
    adm = auth("u_fm")
    assert client.post("/admin/users/u_new2/reject", headers=adm, json={"reason": ""}).status_code == 400
    client.post("/admin/users/u_new2/reject", headers=adm, json={"reason": "명단에 없음"})
    assert "장하린" not in names(client.get("/admin/users", params={"status": "pending"}, headers=adm).json())
    s = client.post("/auth/dev-login", json={"uid": "u_new2"}).json()
    sess = client.post("/auth/session", headers={"Authorization": "Bearer " + s["token"]}).json()
    assert sess["status"] == "rejected" and sess["reason"] == "명단에 없음"
    assert client.get("/attendance/day", headers={"Authorization": "Bearer " + s["token"]}).status_code == 403   # 반려 계정은 업무 화면 불가


def test_overtime_band_times_are_15_minute_units(client, auth):
    own = auth("u_owner")
    assert client.put("/admin/rules", headers=own, json={"band": {"from": "22:10", "to": "06:00", "mult": 2}}).status_code == 400
    assert client.put("/admin/rules", headers=own, json={"band": {"from": "22:15", "to": "06:00", "mult": 2}}).status_code == 200


def test_every_leave_adjustment_is_in_audit_log(client, auth):
    """연차 조정(+/−)은 처리자·대상·일수·사유가 감사 로그에 남고, 실패한 조정은 기록도 잔여 변경도 없다."""
    fm, me = auth("u_fm"), auth("u_me")
    audit = lambda: client.get("/admin/audit", params={"limit": 500}, headers=fm).json()
    n0 = len([a for a in audit() if a["what"] == "연차 조정"])
    assert client.post("/admin/leave-ledger/adjust", headers=fm, json={"uid": "u_me", "days": 2, "reason": "포상 휴가"}).status_code == 200
    assert client.post("/admin/leave-ledger/adjust", headers=fm, json={"uid": "u_me", "days": -1, "reason": "사용 정정"}).status_code == 200
    rows = [a for a in audit() if a["what"] == "연차 조정"]
    assert len(rows) == n0 + 2
    plus, minus = rows[0], rows[1]                                         # 최신순: 나중 조정이 먼저
    assert minus["by"] == "오지원" and minus["target"] == "김서연" and minus["note"] == "-1일 · 사용 정정"
    assert plus["note"] == "+2일 · 포상 휴가" and plus["target_uid"] == "u_me" and plus["by_uid"] == "u_fm"
    before = client.get("/leaves/balance", headers=me).json()["annual_left"]
    assert client.post("/admin/leave-ledger/adjust", headers=fm, json={"uid": "u_me", "days": 1, "reason": ""}).status_code == 400    # 사유 없음
    assert client.post("/admin/leave-ledger/adjust", headers=fm, json={"uid": "u_me", "days": 0, "reason": "정정"}).status_code == 400
    assert client.post("/admin/leave-ledger/adjust", headers=fm, json={"uid": "u_me", "days": 999, "reason": "과다"}).status_code == 400
    assert client.post("/admin/leave-ledger/adjust", headers=fm, json={"uid": "u_me", "days": -40, "reason": "잔여 초과 사용"}).status_code == 422   # 잔여 부족
    assert len([a for a in audit() if a["what"] == "연차 조정"]) == n0 + 2                                                        # 실패는 기록 없음
    assert client.get("/leaves/balance", headers=me).json()["annual_left"] == before
    assert client.post("/admin/leave-ledger/adjust", headers=auth("u_jh"), json={"uid": "u_me", "days": 1, "reason": "권한"}).status_code == 403
