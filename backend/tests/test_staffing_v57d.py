"""v5.7d 상주·비상주 프로젝트 인원 모집: 근무 형태, 필요 인원·부족 인원, 사내 후보(남은 투입율), 확인 카드 투입, 모집 건, 외부 후보, 참고 링크, 권한.
데모: p_demo2(PM 박지훈 u_jh · PL 김서연 u_me · UX 디자인 이한솔 u_tl, 2026-10-15~2027-03-31). 투입 인력이 아닌 재직자 = 한대표(다른 PJT 없음 → 100%),
오지원(p_demo1 구매 담당 20% → 80%)."""
from app.services import project_service as P

from tests.test_pjt_v56 import BODY, _open

PID = "p_demo2"
NEEDS = {"rows": [{"role": "백엔드 개발", "count": 2, "rate": 0.5, "start": "2026-12-01", "end": "2027-03-31"},
                  {"role": "UX 디자인", "count": 1, "rate": 1.0}]}


def _st(client, h, pid=PID):
    r = client.get(f"/projects/{pid}/staffing", headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _needs(client, auth):
    r = client.put(f"/projects/{PID}/needs", json=NEEDS, headers=auth("u_jh"))
    assert r.status_code == 200, r.text
    return r.json()


def test_old_projects_unset_and_roster_unchanged(client, auth, ctx):
    before = client.get(f"/projects/{PID}", headers=auth("u_jh")).json()
    s = _st(client, auth("u_jh"))
    assert s["work"] == {"mode": "미지정", "site": "", "remote": None} and s["work_text"] == "미지정" and s["needs"] == [] and s["recruits"] == []
    after = client.get(f"/projects/{PID}", headers=auth("u_jh")).json()
    assert after["roster"] == before["roster"] and after["labor"] == before["labor"]
    assert "상주" not in client.get("/projects/kinds", headers=auth("u_me")).json()           # 프로젝트 구분 목록은 그대로


def test_reg_work_mode_onsite_remote_and_errors(client, auth, ctx):
    owner = auth("u_owner")
    bad = client.post("/approvals/reg", json={**BODY, "work_mode": "상주"}, headers=owner)
    assert bad.status_code == 422 and "근무지" in bad.text
    assert client.post("/approvals/reg", json={**BODY, "work_mode": "재택"}, headers=owner).status_code == 400
    r = client.post("/approvals/reg", json={**BODY, "name": "원격 건", "work_mode": "비상주", "remote_ok": True}, headers=owner).json()
    assert ["근무 형태", "비상주 · 원격 가능"] in r["fields"]
    BODY2 = {**BODY, "work_mode": "상주", "work_site": "판교 고객 센터", "remote_ok": True}
    import tests.test_pjt_v56 as V
    old = V.BODY
    V.BODY = BODY2
    try:
        _, pid = _open(client, auth)
    finally:
        V.BODY = old
    p = ctx.repo.get("projects", pid)
    assert p["work"] == {"mode": "상주", "site": "판교 고객 센터", "remote": None} and p["client"] == "한국화약" and p["needs"] == []
    assert _st(client, owner, pid)["work_text"] == "상주 · 근무지 판교 고객 센터"


def test_set_work_permissions(client, auth, ctx):
    assert client.put(f"/projects/{PID}/work", json={"mode": "상주", "site": "대성건설 본사"}, headers=auth("u_me")).status_code == 403   # PL
    assert client.put(f"/projects/{PID}/work", json={"mode": "상주"}, headers=auth("u_jh")).status_code == 422                    # 근무지 없음
    assert client.put(f"/projects/{PID}/work", json={"mode": "비상주", "remote": False}, headers=auth("u_fm")).status_code == 200    # 전사 관리자
    assert client.put(f"/projects/{PID}/work", json={"mode": "상주", "site": "대성건설 본사"}, headers=auth("u_jh")).json()["site"] == "대성건설 본사"
    assert ctx.repo.get("projects", PID)["kind"] == "구축"                                                                     # 구분은 그대로
    assert client.put("/projects/p_demo0/work", json={"mode": "비상주"}, headers=auth("u_owner")).status_code == 409             # 완료 PJT


def test_needs_shortage_by_role_and_no_auto_assign(client, auth, ctx):
    roster = ctx.repo.get("projects", PID)["roster"]
    needs = _needs(client, auth)
    assert [n["id"] for n in needs] == ["n1", "n2"] and needs[1]["from"] == "2026-10-15" and needs[1]["to"] == "2027-03-31"
    s = _st(client, auth("u_me"))                                                                      # 투입 인력은 모두 본다
    assert [(n["role"], n["filled"], n["short"]) for n in s["needs"]] == [("백엔드 개발", 0, 2), ("UX 디자인", 1, 0)]
    assert ctx.repo.get("projects", PID)["roster"] == roster                                            # 사람을 넣지 않는다
    assert client.put(f"/projects/{PID}/needs", json=NEEDS, headers=auth("u_me")).status_code == 403
    for bad in ({"role": "PM", "count": 1, "rate": 0.5}, {"role": "QA", "count": 0, "rate": 0.5}, {"role": "QA", "count": 1, "rate": 1.5},
                {"role": "QA", "count": 1, "rate": 0.5, "start": "2027-02-01", "end": "2027-01-01"}):
        assert client.put(f"/projects/{PID}/needs", json={"rows": [bad]}, headers=auth("u_jh")).status_code == 422, bad
    keep = client.put(f"/projects/{PID}/needs", json={"rows": [{**NEEDS["rows"][0], "id": "n1", "count": 3}, {"role": "QA", "count": 1, "rate": 0.5}]},
                      headers=auth("u_jh")).json()
    assert [n["id"] for n in keep] == ["n1", "n3"]                                                      # 고친 줄은 번호 유지, 새 줄은 새 번호


def test_candidates_by_free_rate_and_visibility(client, auth, ctx):
    _needs(client, auth)
    c = client.get(f"/projects/{PID}/needs/n1/candidates", headers=auth("u_jh")).json()               # 필요 50%
    assert [(x["n"], x["uid"], x["free"]) for x in c["rows"]] == [(1, "u_owner", 1.0), (2, "u_fm", 0.8)] and c["show_free"] and c["can_assign"]
    assert all({"name", "rank", "org"} <= set(x) for x in c["rows"]) and "역할·기술로는 거르지 않음" in c["basis"]
    full = client.get(f"/projects/{PID}/needs/n2/candidates", headers=auth("u_jh")).json()           # 필요 100% → 오지원(80%) 빠짐
    assert [x["uid"] for x in full["rows"]] == ["u_owner"]
    plain = client.get(f"/projects/{PID}/needs/n1/candidates", headers=auth("u_me")).json()           # PL: 후보는 보되 남은 투입율은 못 본다
    assert [x["uid"] for x in plain["rows"]] == ["u_owner", "u_fm"] and all("free" not in x for x in plain["rows"]) and not plain["can_assign"]
    u = dict(ctx.repo.get("users", "u_fm"))
    u.pop("id", None)
    ctx.repo.update("users", "u_fm", {"status": "inactive"})
    assert [x["uid"] for x in client.get(f"/projects/{PID}/needs/n1/candidates", headers=auth("u_jh")).json()["rows"]] == ["u_owner"]   # 재직자만
    assert client.get(f"/projects/{PID}/needs/n1/candidates", headers=auth("u_new1")).status_code in (401, 403)


def test_peak_load_counts_overlap_only(ctx):
    from app.services import staffing_service as SS
    assert SS.peak_load(ctx, "u_me", "2026-12-01", "2026-12-31", "p_none") == 1.5                     # demo1 PM 50% + demo2 PL 100%
    assert SS.peak_load(ctx, "u_tl", "2027-01-01", "2027-02-28", PID) == 1.0                          # demo1 만(demo2 는 제외 대상)
    assert SS.peak_load(ctx, "u_me", "2026-03-01", "2026-08-31", "p_none") == 0                        # 완료 PJT(demo0)는 넣지 않음


def test_assign_needs_confirm_card_and_keeps_labor_formula(client, auth, ctx):
    _needs(client, auth)
    before = ctx.repo.get("projects", PID)["roster"]
    prev = client.post(f"/projects/{PID}/needs/n1/assign", json={"uid": "u_fm"}, headers=auth("u_jh")).json()
    assert prev["saved"] is False and prev["card"]["role"] == "백엔드 개발" and prev["card"]["rate"] == 0.5 and prev["card"]["cost"] > 0
    assert ctx.repo.get("projects", PID)["roster"] == before                                            # 확인 전 = 저장 안 함
    assert client.post(f"/projects/{PID}/needs/n1/assign", json={"uid": "u_fm", "confirm": True}, headers=auth("u_me")).status_code == 403   # PL
    assert client.post(f"/projects/{PID}/needs/n1/assign", json={"uid": "u_fm", "confirm": True}, headers=auth("u_fm")).status_code == 403   # 투입 안 된 전사 관리자
    assert client.post(f"/projects/{PID}/needs/n2/assign", json={"uid": "u_fm", "confirm": True}, headers=auth("u_jh")).status_code == 409   # 남은 80% < 100%
    ok = client.post(f"/projects/{PID}/needs/n1/assign", json={"uid": "u_fm", "confirm": True}, headers=auth("u_jh")).json()
    assert ok["saved"] and ok["card"] == prev["card"]
    p = ctx.repo.get("projects", PID)
    new = p["roster"][-1]
    assert len(p["roster"]) == len(before) + 1 and {k: new[k] for k in ("uid", "role", "rate", "from", "to")} == {"uid": "u_fm", "role": "백엔드 개발", "rate": 0.5, "from": "2026-12-01", "to": None}
    row = next(r for r in P.roster_view(ctx, p)[0] if r["uid"] == "u_fm")
    from app.domain.labor import cost
    assert row["cost"] == cost(row["monthly"], 0.5 * P.months_between("2026-12-01", "2027-03-31")) == ok["card"]["cost"]
    assert [(n["filled"], n["short"]) for n in _st(client, auth("u_jh"))["needs"]][0] == (1, 1)
    assert client.post(f"/projects/{PID}/needs/n1/assign", json={"uid": "u_fm", "confirm": True}, headers=auth("u_jh")).status_code == 409   # 이미 투입


def test_recruit_external_cands_links_and_privacy(client, auth, ctx):
    _needs(client, auth)
    assert client.post(f"/projects/{PID}/recruits", json={"need_id": "n1"}, headers=auth("u_jh")).status_code == 422          # 근무 형태 미지정
    client.put(f"/projects/{PID}/work", json={"mode": "상주", "site": "대성건설 본사"}, headers=auth("u_jh"))
    assert client.post(f"/projects/{PID}/recruits", json={"need_id": "n2"}, headers=auth("u_jh")).status_code == 422          # 부족 인원 없음
    assert client.post(f"/projects/{PID}/recruits", json={"need_id": "n1"}, headers=auth("u_me")).status_code == 403          # PL
    assert client.post(f"/projects/{PID}/recruits", json={"need_id": "n1", "count": 3}, headers=auth("u_jh")).status_code == 422
    r = client.post(f"/projects/{PID}/recruits", json={"need_id": "n1"}, headers=auth("u_jh")).json()
    assert (r["mode"], r["site"], r["role"], r["count"], r["rate"], r["status"]) == ("상주", "대성건설 본사", "백엔드 개발", 2, 0.5, "모집 중")
    assert client.post(f"/projects/{PID}/recruits", json={"need_id": "n1"}, headers=auth("u_jh")).status_code == 409          # 마감 전 중복
    users, roster, msgs = len(ctx.repo.find("users")), ctx.repo.get("projects", PID)["roster"], len(ctx.repo.find("pjt_msgs", where={"pid": PID}))
    c = client.post(f"/recruits/{r['id']}/cands", json={"name": "외부 A", "role": "백엔드", "avail_from": "2027-01-01", "onsite_ok": True, "memo": "단가 협의 필요"},
                    headers=auth("u_jh")).json()
    assert c["status"] == "후보 검토" and c["cands"][0]["status"] == "검토 전" and c["cands"][0]["memo"] == "단가 협의 필요"
    assert len(ctx.repo.find("users")) == users and ctx.repo.get("projects", PID)["roster"] == roster                        # 계정·투입 인력 없음
    assert len(ctx.repo.find("pjt_msgs", where={"pid": PID})) == msgs                                                         # 방 초대·안내 없음
    up = client.patch(f"/recruits/{r['id']}/cands/c1", json={"status": "적합"}, headers=auth("u_jh")).json()
    assert up["cands"][0]["status"] == "적합" and up["cands"][0]["name"] == "외부 A" and not ctx.repo.find("orders", where={"pid": PID, "item": "외부 A"})
    assert client.post(f"/recruits/{r['id']}/cands", json={"name": "B"}, headers=auth("u_me")).status_code == 403
    plain = _st(client, auth("u_me"))["recruits"][0]                                                                          # 일반 투입 인력
    assert plain["cands"] is None and plain["cand_n"] == {"검토 전": 0, "적합": 1, "제외": 0} and "외부 A" not in str(plain) and "단가" not in str(plain)
    assert _st(client, auth("u_jh"))["recruits"][0]["cands"][0]["name"] == "외부 A"
    for bad in ("javascript:alert(1)", "ftp://x.kr/a", "notaurl"):
        assert client.post(f"/recruits/{r['id']}/links", json={"url": bad}, headers=auth("u_jh")).status_code == 400, bad
    lk = client.post(f"/recruits/{r['id']}/links", json={"url": "https://jobs.example.com/p/1", "src": "예시 공고"}, headers=auth("u_jh")).json()["links"]
    assert lk == [{"id": "l1", "url": "https://jobs.example.com/p/1", "src": "예시 공고", "checked": "2026-11-27", "by": "u_jh"}]
    assert client.delete(f"/recruits/{r['id']}/links/l1", headers=auth("u_jh")).json()["links"] == []
    assert client.patch(f"/recruits/{r['id']}", json={"status": "보류"}, headers=auth("u_jh")).status_code == 400
    assert client.patch(f"/recruits/{r['id']}", json={"status": "마감"}, headers=auth("u_jh")).json()["status"] == "마감"
    assert client.post(f"/recruits/{r['id']}/cands", json={"name": "C"}, headers=auth("u_jh")).status_code == 409


def test_open_recruit_list_permissions(client, auth):
    _needs(client, auth)
    client.put(f"/projects/{PID}/work", json={"mode": "비상주", "remote": True}, headers=auth("u_jh"))
    rid = client.post(f"/projects/{PID}/recruits", json={"need_id": "n1"}, headers=auth("u_jh")).json()["id"]
    assert [x["id"] for x in client.get("/recruits", headers=auth("u_jh")).json()] == [rid]       # PM: 자기 PJT
    assert [x["id"] for x in client.get("/recruits", headers=auth("u_fm")).json()] == [rid]       # 전사 관리자: 전부
    assert client.get("/recruits", headers=auth("u_me")).json() == []                               # demo1 PM 이지만 그 PJT 모집 없음
    assert client.get("/recruits", headers=auth("u_tl")).status_code == 403                         # PM 아님
    one = client.get("/recruits", headers=auth("u_owner")).json()[0]
    assert one["code"] == "PJT-2026-022" and one["remote"] is True and one["site"] == ""
