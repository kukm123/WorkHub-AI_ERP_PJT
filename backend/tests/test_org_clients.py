"""조직 구분(본부·팀·파트) 규칙과 경로 표시, 거래처(외근지) 등록과 외근 처리."""
from tests.conftest import BUSAN, HQ, samples

PANGYO_CLIENT = samples(37.3948, 127.1111)      # 시드 거래처 '대성건설 판교 현장' 안
FAR = samples(35.1796, 129.0756)                # 부산: 등록 거래처 아님


def settings(client, h):
    return client.get("/admin/settings", headers=h).json()


# ---------- 조직 ----------
def test_org_kinds_and_tree_paths(client, auth):
    s = settings(client, auth("u_owner"))
    by = {o["id"]: o for o in s["orgs"]}
    assert [o["kind"] for o in s["orgs"] if o["id"] in ("o1", "o2", "o4", "o8")] == ["본부", "팀", "파트", "파트"]
    assert by["o4"]["path"] == "개발본부 › 개발1팀 › 백엔드파트"            # 본부-팀-파트
    assert by["o7"]["path"] == "경영지원본부 › 재무팀"                      # 본부-팀
    assert by["o8"]["path"] == "개발본부 › 인프라파트"                      # 본부-파트(팀 없이)
    assert by["o6"]["path"] == "경영지원본부"                               # 본부 단독
    ids = [o["id"] for o in s["orgs"]]
    assert ids.index("o1") < ids.index("o2") < ids.index("o4") and by["o4"]["depth"] == 2 and by["o8"]["depth"] == 1


def test_org_parent_rules(client, auth):
    h = auth("u_owner")
    ok = client.post("/admin/orgs", json={"name": "보안파트", "kind": "파트", "parent": "o6"}, headers=h)
    assert ok.status_code == 200 and ok.json()["kind"] == "파트"                        # 본부 아래 파트
    assert client.post("/admin/orgs", json={"name": "새본부", "kind": "본부"}, headers=h).status_code == 200
    bad = [{"name": "x", "kind": "본부", "parent": "o1"}, {"name": "x", "kind": "팀"}, {"name": "x", "kind": "팀", "parent": "o2"},
           {"name": "x", "kind": "파트", "parent": "o4"}, {"name": "x", "kind": "파트"}, {"name": "x", "kind": "과", "parent": "o1"}]
    for b in bad:
        assert client.post("/admin/orgs", json=b, headers=h).status_code in (400, 422), b
    assert client.post("/admin/orgs", json={"name": "개발1팀", "kind": "팀", "parent": "o1"}, headers=h).status_code == 409   # 같은 상위 아래 중복
    assert client.post("/admin/orgs", json={"name": "개발1팀", "kind": "팀", "parent": "o6"}, headers=h).status_code == 200  # 다른 본부는 허용


def test_org_move_rename_delete(client, auth):
    h = auth("u_owner")
    assert client.patch("/admin/orgs/o8", json={"parent": "o2"}, headers=h).json()["parent"] == "o2"          # 파트를 팀 아래로 이동
    assert client.patch("/admin/orgs/o2", json={"parent": "o6"}, headers=h).status_code == 200                # 팀을 다른 본부로
    assert client.patch("/admin/orgs/o2", json={"parent": "o4"}, headers=h).status_code == 422                # 팀은 파트 아래 불가
    assert client.patch("/admin/orgs/o1", json={"parent": "o6"}, headers=h).status_code == 422                # 본부는 최상위
    assert client.patch("/admin/orgs/o5", json={"name": "웹파트"}, headers=h).json()["name"] == "웹파트"
    assert client.delete("/admin/orgs/o2", headers=h).status_code == 409        # 하위 조직 있음
    assert client.delete("/admin/orgs/o4", headers=h).status_code == 409        # 소속 직원 있음(김서연)
    assert client.delete("/admin/orgs/o3", headers=h).status_code == 200        # 비어 있는 팀
    assert client.delete("/admin/orgs/o3", headers=h).status_code == 404


def test_org_changes_are_owner_only(client, auth):
    for uid in ("u_fm", "u_me"):
        r = client.post("/admin/orgs", json={"name": "x", "kind": "본부"}, headers=auth(uid))
        assert r.status_code == 403


def test_user_list_and_session_show_full_org_path(client, auth):
    adm = auth("u_fm")
    users = {u["name"]: u for u in client.get("/admin/users", headers=adm).json()}
    assert users["김서연"]["org_path"] == "개발본부 › 개발1팀 › 백엔드파트"
    assert users["오지원"]["org_path"] == "경영지원본부 › 재무팀"
    assert users["한대표"]["org_path"] == "경영지원본부"
    assert users["윤서준"]["org_path"] == ""                                      # 승인 전
    hr = {**users["박지훈"]["hr"], "org": "o8"}                                   # 본부 직속 파트로 배정
    assert client.put("/admin/users/u_jh/hr", json={"hr": hr}, headers=adm).status_code == 200
    users = {u["name"]: u for u in client.get("/admin/users", headers=adm).json()}
    assert users["박지훈"]["org_path"] == "개발본부 › 인프라파트"
    assert client.post("/auth/session", headers=auth("u_jh")).json()["org_path"] == "개발본부 › 인프라파트"
    # 본부 직속 파트도 본부의 근로제도를 상속(R1 일반 근무). 박지훈은 개별 지정(R3)이라 그대로 외근직
    d = client.get("/attendance/day", headers=auth("u_jh")).json()
    assert d["regime"]["id"] == "R3"


def test_old_data_without_kind_is_repaired(app):
    from app.services.settings_service import ensure_org_kinds, load_cfg
    ctx = app.state.ctx
    for oid in ("o1", "o2", "o4"):
        ctx.repo.put("orgs", oid, {k: v for k, v in ctx.repo.get("orgs", oid).items() if k not in ("id", "kind")})
    assert [o["kind"] for o in load_cfg(ctx.repo)["orgs"] if o["id"] in ("o1", "o2", "o4")] == ["본부", "팀", "파트"]
    ensure_org_kinds(ctx.repo)
    assert ctx.repo.get("orgs", "o4")["kind"] == "파트"


# ---------- 사업장 ----------
def test_site_with_address_and_radius_limits(client, auth):
    h = auth("u_owner")
    r = client.post("/admin/sites", json={"name": "강남 오피스", "lat": 37.4979, "lng": 127.0276, "r": 150, "addr": "서울 강남구 테헤란로"}, headers=h)
    assert r.status_code == 200 and r.json()["addr"] == "서울 강남구 테헤란로"
    assert client.post("/admin/sites", json={"name": "큰곳", "lat": 37, "lng": 127, "r": 6000}, headers=h).status_code == 422
    assert client.patch("/admin/sites/s1", json={"addr": "서울 영등포구 당산동"}, headers=h).json()["addr"] == "서울 영등포구 당산동"


# ---------- 거래처 ----------
def test_client_crud_and_permissions(client, auth):
    adm, mem = auth("u_fm"), auth("u_me")
    c = client.get("/admin/settings", headers=adm).json()["clients"]
    assert {x["name"] for x in c} == {"대성건설 판교 현장", "한빛유통 본사"}
    r = client.post("/admin/clients", json={"name": "삼진테크", "lat": 37.48, "lng": 126.88, "r": 250, "addr": "서울 금천구"}, headers=adm)
    assert r.status_code == 200 and r.json()["active"] is True
    cid = r.json()["id"]
    assert client.post("/admin/clients", json={"name": "삼진테크", "lat": 37, "lng": 127}, headers=adm).status_code == 409
    assert client.post("/admin/clients", json={"name": "범위밖", "lat": 37, "lng": 127, "r": 10}, headers=adm).status_code == 422
    assert client.post("/admin/clients", json={"name": "좌표없음"}, headers=adm).status_code == 400
    assert client.post("/admin/clients", json={"name": "x", "lat": 37, "lng": 127}, headers=mem).status_code == 403
    assert client.patch(f"/admin/clients/{cid}", json={"r": 400, "active": False}, headers=adm).json()["r"] == 400
    assert client.delete(f"/admin/clients/{cid}", headers=adm).status_code == 200
    assert client.delete(f"/admin/clients/{cid}", headers=adm).status_code == 404
    whats = [a["what"] for a in client.get("/admin/audit", headers=adm).json()]
    assert {"거래처 추가", "거래처 수정", "거래처 삭제"} <= set(whats)


# ---------- 외근 처리 ----------
def test_field_punch_inside_registered_client_is_recorded_with_client(client, auth):
    h = auth("u_me")
    r = client.post("/attendance/punch", headers=h, json={"kind": "field", "samples": PANGYO_CLIENT})
    assert r.status_code == 200 and r.json()["client"] == "대성건설 판교 현장"
    q = client.get("/admin/attendance/pending", headers=auth("u_fm")).json()
    assert all("미등록 외근지" not in p["flags"] for p in q["flagged"] if p["client"])


def test_field_punch_outside_any_client_is_tagged_for_admin(client, auth, ctx):
    r = client.post("/attendance/punch", headers=auth("u_me"), json={"kind": "field", "samples": FAR})
    assert r.status_code == 200 and r.json()["client"] is None
    tags = ctx.repo.get("punch_flags", r.json()["id"])["tags"]
    assert "미등록 외근지" in tags and "반경 이탈" not in tags            # 외근은 반경 이탈로 보지 않음
    assert "flags" not in r.json()


def test_gated_in_inside_client_suggests_field(client, auth):
    h = auth("u_me")                                                      # 시차 근무(위치 제한)
    r = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": PANGYO_CLIENT})
    assert r.status_code == 422 and r.json()["error"]["code"] == "in_client_site"
    assert "대성건설 판교 현장" in r.json()["error"]["message"] and "외근" in r.json()["error"]["message"]
    r = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": FAR})
    assert r.json()["error"]["code"] == "out_of_radius"                    # 거래처가 아니면 기존 안내
    assert client.post("/attendance/punch", headers=h, json={"kind": "dirIn", "samples": PANGYO_CLIENT}).status_code == 200


def test_inactive_client_is_not_matched(client, auth):
    client.patch("/admin/clients/c1", json={"active": False}, headers=auth("u_fm"))
    r = client.post("/attendance/punch", headers=auth("u_me"), json={"kind": "field", "samples": PANGYO_CLIENT})
    assert r.json()["client"] is None


def test_seed_field_punch_matches_client(ctx):
    pj = ctx.repo.find("punches", {"uid": "u_jh", "kind": "field"})
    assert sorted(p.get("client_name") or "-" for p in pj) == ["-", "대성건설 판교 현장", "대성건설 판교 현장"]   # 판교 2건 일치, 부산 1건은 미등록
