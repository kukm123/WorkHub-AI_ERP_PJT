"""v5.7c 비용 구조 생키·워터폴 집계(읽기 전용): 착수일 연도 배정액, 부서·사람 계획 인건비, 프로젝트 원장, 권한."""
from app.services import project_service as P


def _flow(client, h, year="2026"):
    r = client.get(f"/admin/dashboard/cost-flow?year={year}", headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def test_year_items_equal_project_alloc_by_start_year(client, auth, ctx):
    c = _flow(client, auth("u_owner"))
    starts = [p for p in ctx.repo.find("projects") if p["period"]["start"].startswith("2026")]
    alloc = sum(sum(b["alloc"] for b in p["budget"]) for p in starts)
    assert c["total"] == alloc == sum(i["alloc"] for i in c["items"]) == sum(p["alloc"] for p in c["projects"])
    assert "착수일 연도 기준" in c["basis"] and [i["name"] for i in c["items"]] == ["인건비", "외주비", "재료/장비비", "제경비"]   # 기타비용 행 없음 → 노드 없음
    lab = next(i for i in c["items"] if i["k"] == "labor")
    assert sum(p["alloc"] for p in lab["projects"]) == lab["alloc"]
    assert any(p["code"] == "PJT-2026-014" and p["end"].startswith("2027") for p in c["projects"])                 # 해를 넘겨도 착수 연도에만
    assert _flow(client, auth("u_owner"), "2027")["items"] == []
    assert "sales" not in c and "profit" not in c


def test_etc_item_appears_only_when_allocated(client, auth, ctx):
    p = ctx.repo.get("projects", "p_demo1")
    ctx.repo.update("projects", "p_demo1", {"budget": p["budget"] + [{"k": "etc", "name": "기타비용", "pct": 1, "alloc": 0}]})
    assert "etc" not in [i["k"] for i in _flow(client, auth("u_owner"))["items"]]                                 # 배정 0 은 노드 없음
    ctx.repo.update("projects", "p_demo1", {"budget": p["budget"] + [{"k": "etc", "name": "기타비용", "pct": 1, "alloc": 5_000_000}]})
    it = next(i for i in _flow(client, auth("u_owner"))["items"] if i["k"] == "etc")
    assert it["name"] == "기타비용" and it["alloc"] == 5_000_000


def test_dept_and_people_labor_plan(client, auth, ctx):
    c = _flow(client, auth("u_owner"))
    plan = sum(r["cost"] for p in ctx.repo.find("projects") if p["period"]["start"].startswith("2026") for r in P.roster_view(ctx, p)[0])
    assert c["labor_total"] == plan == sum(d["cost"] for d in c["depts"]) == sum(x["cost"] for x in c["people"])
    me = next(x for x in c["people"] if x["uid"] == "u_me")
    assert len(me["projects"]) >= 2 and me["cost"] == sum(p["cost"] for p in me["projects"])                        # 여러 프로젝트면 합침
    hr = dict(ctx.repo.get("users", "u_me")["hr"])
    hr["org"] = ""
    ctx.repo.update("users", "u_me", {"hr": hr})
    c = _flow(client, auth("u_owner"))
    assert any(d["name"] == "소속 없음" and "u_me" in d["people"] for d in c["depts"])


def test_cost_flow_permissions(client, auth):
    assert client.get("/admin/dashboard/cost-flow", headers=auth("u_fm")).status_code == 200                       # 전사 관리자
    for uid in ("u_tl", "u_me"):                                                                                  # 조직 관리자·일반 직원
        assert client.get("/admin/dashboard/cost-flow", headers=auth(uid)).status_code == 403, uid


def test_project_ledger_read_only_and_scoped(client, auth, ctx):
    r = client.get("/projects/p_demo1/budget-ledger", headers=auth("u_me")).json()
    assert r["rows"][0]["reason"] == "기존 집행(이관)" and {"k", "name", "kind", "amount", "reason", "t", "ref"} <= set(r["rows"][0])
    assert [b["spent"] for b in r["budget"]] == [b["spent"] for b in client.get("/projects/p_demo1", headers=auth("u_me")).json()["budget"]]
    closed = client.get("/projects/p_demo0/budget-ledger", headers=auth("u_me")).json()
    assert closed["closed"] and closed["returned"] == 20_000_000
    u = dict(ctx.repo.get("users", "u_me"))
    u.pop("id", None)
    ctx.repo.put("users", "u_x", {**u, "name": "외부인", "email": "x@company.kr"})
    assert client.get("/projects/p_demo1/budget-ledger", headers=auth("u_x")).status_code == 403                   # 투입되지 않은 직원
    assert client.get("/projects/p_demo1/budget-ledger", headers=auth("u_owner")).status_code == 200
    assert client.post("/projects/p_demo1/budget-ledger", headers=auth("u_owner"), json={}).status_code in (404, 405)   # 고치는 기능 없음
