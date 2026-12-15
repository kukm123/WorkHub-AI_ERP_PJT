"""Phase 1: 가입 신청 → 승인/반려 → 인사정보 → 관리자 지정 → 감사 로그."""

HR = {"empNo": "E-0100", "dept": "개발1팀", "rank": "대리", "hire": "2026-11-01", "org": "o4", "site": "s1", "leave": 15}


def signup(client, email="new.user@gmail.com", name="신규자"):
    r = client.post("/auth/dev-signup", json={"email": email, "name": name})
    assert r.status_code == 200
    return r.json()


def test_signup_creates_pending_and_is_gated(client):
    s = signup(client)
    assert s["user"]["status"] == "pending" and s["user"]["role"] == "member"
    h = {"Authorization": "Bearer " + s["token"]}
    assert client.get("/attendance/day", headers=h).status_code == 403
    assert client.post("/auth/session", headers=h).json()["status"] == "pending"
    again = signup(client)                                   # 같은 이메일 재가입은 같은 계정
    assert again["user"]["id"] == s["user"]["id"]


def test_owner_email_bootstraps_owner(client):
    s = signup(client, "owner@company.kr", "소유자")
    assert s["user"]["role"] == "owner" and s["user"]["status"] == "active"


def test_approve_requires_hr_fields(client, auth):
    uid = signup(client)["user"]["id"]
    adm = auth("u_fm")
    r = client.post(f"/admin/users/{uid}/approve", json={"hr": {"empNo": "E-1"}}, headers=adm)
    assert r.status_code == 400 and r.json()["error"]["code"] == "hr_missing"
    bad = {**HR, "org": "nope"}
    assert client.post(f"/admin/users/{uid}/approve", json={"hr": bad}, headers=adm).status_code == 400
    dup = {**HR, "empNo": "E-0021"}                          # 김서연 사번
    assert client.post(f"/admin/users/{uid}/approve", json={"hr": dup}, headers=adm).status_code == 409


def test_approve_then_can_use_system(client, auth):
    s = signup(client)
    uid, h = s["user"]["id"], {"Authorization": "Bearer " + s["token"]}
    r = client.post(f"/admin/users/{uid}/approve", json={"hr": HR}, headers=auth("u_fm"))
    assert r.status_code == 200 and r.json()["status"] == "active"
    assert client.get("/attendance/day", headers=h).status_code == 401          # 이전 토큰은 폐기 → 재로그인 필요
    h2 = auth(uid)
    d = client.get("/attendance/day", headers=h2).json()
    assert d["regime"]["id"] == "R2" and d["site"]["name"] == "본사"             # 조직 상속(백엔드파트=시차)
    assert client.post(f"/admin/users/{uid}/approve", json={"hr": HR}, headers=auth("u_fm")).status_code == 409


def test_reject_needs_reason_and_blocks(client, auth):
    uid = signup(client)["user"]["id"]
    adm = auth("u_fm")
    assert client.post(f"/admin/users/{uid}/reject", json={"reason": ""}, headers=adm).status_code == 400
    r = client.post(f"/admin/users/{uid}/reject", json={"reason": "명단에 없음"}, headers=adm)
    assert r.json()["status"] == "rejected" and r.json()["reason"] == "명단에 없음"
    assert client.get("/attendance/day", headers=auth(uid)).status_code == 403


def test_only_owner_grants_admin_and_owner_is_protected(client, auth, ctx):
    assert client.post("/admin/users/u_me/admin", json={"on": True}, headers=auth("u_fm")).status_code == 403
    assert client.post("/admin/users/u_owner/admin", json={"on": False}, headers=auth("u_owner")).status_code == 403
    assert client.post("/admin/users/u_new1/admin", json={"on": True}, headers=auth("u_owner")).status_code == 422
    r = client.post("/admin/users/u_me/admin", json={"on": True}, headers=auth("u_owner"))
    assert r.json()["role"] == "admin"
    assert client.post("/admin/users/u_me/admin", json={"on": False}, headers=auth("u_owner")).json()["role"] == "member"


def test_owner_and_self_cannot_be_suspended(client, auth):
    assert client.post("/admin/users/u_owner/suspend", json={"on": True}, headers=auth("u_fm")).status_code == 403
    assert client.post("/admin/users/u_fm/suspend", json={"on": True}, headers=auth("u_fm")).status_code == 403


def test_update_hr_validates_and_audits(client, auth):
    adm = auth("u_fm")
    hr = {**HR, "empNo": "E-0021", "dept": "개발2팀", "org": "o3", "wage": 20000}
    r = client.put("/admin/users/u_me/hr", json={"hr": hr}, headers=adm)
    assert r.status_code == 200 and r.json()["hr"]["dept"] == "개발2팀"
    assert client.put("/admin/users/u_me/hr", json={"hr": {**hr, "regime": "R9"}}, headers=adm).status_code == 400
    log = client.get("/admin/audit", headers=adm).json()
    assert log[0]["what"] == "인사정보 수정" and log[0]["target"] == "김서연" and log[0]["by"] == "오지원"


def test_audit_trail_of_admin_actions(client, auth):
    uid = signup(client)["user"]["id"]
    client.post(f"/admin/users/{uid}/approve", json={"hr": HR}, headers=auth("u_fm"))
    whats = [a["what"] for a in client.get("/admin/audit", headers=auth("u_fm")).json()]
    assert "가입 신청" in whats and "가입 승인" in whats


def test_admin_registers_employee_directly(client, auth):
    adm = auth("u_fm")
    hr = {"empNo": "E-0099", "dept": "개발1팀", "rank": "사원", "hire": "2026-11-02", "org": "o2", "site": "s1"}
    r = client.post("/admin/users", headers=adm, json={"name": "신규직원", "email": "New.Staff@company.kr", "hr": hr})
    assert r.status_code == 200 and r.json()["status"] == "active" and r.json()["role"] == "member" and r.json()["email"] == "new.staff@company.kr"
    assert client.post("/admin/users", headers=adm, json={"name": "중복", "email": "new.staff@company.kr", "hr": {**hr, "empNo": "E-0100"}}).status_code == 409
    assert client.post("/admin/users", headers=adm, json={"name": "사번중복", "email": "x@company.kr", "hr": hr}).status_code == 409
    assert client.post("/admin/users", headers=adm, json={"name": "", "email": "y@company.kr", "hr": hr}).status_code == 400
    assert client.post("/admin/users", headers=adm, json={"name": "메일오류", "email": "not-an-email", "hr": hr}).status_code == 400
    assert client.post("/admin/users", headers=adm, json={"name": "필수누락", "email": "z@company.kr", "hr": {}}).status_code == 400
    assert client.post("/admin/users", headers=auth("u_me"), json={"name": "권한", "email": "w@company.kr", "hr": hr}).status_code == 403
    assert client.post("/admin/users", headers=auth("u_tl"), json={"name": "조직관리자", "email": "v@company.kr", "hr": hr}).status_code == 403
    assert client.post("/auth/dev-login", json={"uid": next(u["id"] for u in client.get("/admin/users", headers=adm).json() if u["name"] == "신규직원")}).status_code == 200
    log = client.get("/admin/audit", headers=adm).json()
    assert any(a["what"] == "직원 등록" and a["target"] == "신규직원" for a in log)


def test_hr_dept_follows_org_and_rank_comes_from_company_list(client, auth):
    """부서는 소속 조직 이름이고, 직급은 회사 기준 목록에 있는 값만 받는다."""
    adm, owner = auth("u_fm"), auth("u_owner")
    ranks = client.get("/admin/settings", headers=owner).json()["ranks"]
    assert "사원" in ranks and "부장" in ranks
    assert client.put("/admin/ranks", json={"ranks": ["사원"]}, headers=adm).status_code == 403
    assert client.put("/admin/ranks", json={"ranks": []}, headers=owner).status_code == 400
    assert client.put("/admin/ranks", json={"ranks": ["사원", "사원"]}, headers=owner).status_code == 400
    saved = client.put("/admin/ranks", json={"ranks": [" 팀장 ", "사원", ""]}, headers=owner)
    assert saved.status_code == 200 and saved.json()["ranks"] == ["팀장", "사원"]
    hr = {"empNo": "E-0021", "dept": "없는부서", "rank": "사원", "hire": "2026-11-01", "org": "o3", "site": "s1"}
    got = client.put("/admin/users/u_me/hr", json={"hr": hr}, headers=adm)
    assert got.status_code == 200 and got.json()["hr"]["dept"] == "개발2팀" and got.json()["hr"]["rank"] == "사원"
    assert client.put("/admin/users/u_me/hr", json={"hr": {**hr, "rank": "상무보"}}, headers=adm).status_code == 400


def test_org_chart_data_head_and_today_stats(client, auth):
    own = auth("u_owner")
    s = client.get("/admin/settings", headers=own).json()
    dev = next(o for o in s["orgs"] if o["name"] == "개발본부")
    assert dev["stat"]["total"] == 3 and dev["stat"]["present"] + dev["stat"]["none"] == 3 and dev["head_info"] is None
    team = next(o for o in s["orgs"] if o["name"] == "개발1팀")
    assert "박지훈" in [m["name"] for m in team["members_info"]] and team["stat"]["total"] == 3          # 하위 파트(백엔드) 직원 포함
    assert [e["name"] for e in s["execs"]] == ["한대표"] and {p["name"] for p in s["people"]} >= {"김서연", "박지훈"}
    r = client.patch(f"/admin/orgs/{team['id']}", json={"head": "u_jh"}, headers=own)
    assert r.status_code == 200 and r.json()["head"] == "u_jh"
    s = client.get("/admin/settings", headers=own).json()
    assert next(o for o in s["orgs"] if o["id"] == team["id"])["head_info"]["name"] == "박지훈"
    assert client.patch(f"/admin/orgs/{team['id']}", json={"head": "u_nobody"}, headers=own).status_code == 400
    assert client.patch(f"/admin/orgs/{team['id']}", json={"head": ""}, headers=own).json()["head"] is None
    r = client.post("/admin/orgs", json={"kind": "팀", "name": "개발3팀", "parent": dev["id"], "head": "u_me"}, headers=own)
    assert r.status_code == 200 and r.json()["head"] == "u_me"


def test_staff_list_shows_all_hr_fields_and_leave_projection(client, auth):
    rows = {u["name"]: u for u in client.get("/admin/users", headers=auth("u_fm")).json()}
    d = rows["김서연"]["detail"]                                     # 2022-02-01 입사, 기준일 2026-11-27
    assert d["tenure"] == {"years": 4, "months": 9} and d["regime"] == "시차 근무" and d["regime_source"] == "백엔드파트 설정" and d["site"] == "본사"
    assert d["this_year"] == 16 and d["next_year"]["annual"] == 17 and d["next_year"]["items"][0]["date"] == "2027-02-01"
    assert rows["박지훈"]["detail"]["regime_source"] == "개별 지정"
    assert "detail" not in rows["윤서준"]                              # 승인 대기(인사정보 없음)는 계산값 없음
    hr = {"empNo": "E-0200", "dept": "개발1팀", "rank": "사원", "hire": "2026-06-15", "org": "o2", "site": "s1"}
    client.post("/admin/users", headers=auth("u_fm"), json={"name": "신입", "email": "rookie@company.kr", "hr": hr})
    n = {u["name"]: u for u in client.get("/admin/users", headers=auth("u_fm")).json()}["신입"]["detail"]
    assert n["tenure"] == {"years": 0, "months": 5} and n["next_year"]["annual"] == 15 and n["next_year"]["monthly"] >= 1   # 1년 미만: 월차 + 내년 6/15 연차 15일


def test_rank_tenure_and_auto_rank_since(client, auth):
    adm = auth("u_fm")
    get = lambda n: {u["name"]: u for u in client.get("/admin/users", headers=adm).json()}[n]
    me = get("김서연")
    assert me["detail"]["rank_tenure"] == {"years": 4, "months": 9, "since": "2022-02-01", "assumed": True}   # 발령일 없으면 입사일
    hr = {**me["hr"], "rankSince": "2025-03-01"}
    client.put("/admin/users/u_me/hr", headers=adm, json={"hr": hr})
    assert get("김서연")["detail"]["rank_tenure"] == {"years": 1, "months": 8, "since": "2025-03-01", "assumed": False}
    client.put("/admin/users/u_me/hr", headers=adm, json={"hr": {**hr, "rank": "부장"}})           # 직급 변경 → 발령일 오늘
    assert get("김서연")["hr"]["rankSince"] == "2026-11-27" and get("김서연")["detail"]["rank_tenure"]["years"] == 0
    assert client.put("/admin/users/u_me/hr", headers=adm, json={"hr": {**hr, "rankSince": "2020-01-01"}}).status_code == 400   # 입사일 이전 불가
