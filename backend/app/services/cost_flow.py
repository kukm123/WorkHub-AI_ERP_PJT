"""v5.7c 비용 구조 생키·워터폴용 읽기 전용 집계. 매출은 없으므로 이익은 계산하지 않는다(비용만).
- year_flow: 관리자 대시보드(소유자·전사 관리자). 그해 착수(period.start 의 연도) 프로젝트의 항목별 배정액과 프로젝트별 구성,
  투입 인력 계획 인건비(roster_view 의 cost = 기준 월 투입금 × 투입율 × 개월)를 부서(사람의 현재 hr.org)·사람별로 합친다.
- ledger: 프로젝트 한 건의 예산 원장 줄(읽기 전용, 권한은 프로젝트 상세와 같다). 원장을 고치는 기능은 없다.
계산 방식(배정·사용·잔여·반납)은 project_service·budget 의 것을 그대로 쓴다."""
from app.domain import budget as B
from app.services import project_service as P
from app.services.settings_service import load_cfg

NO_ORG = "소속 없음"


def _years(ctx) -> list:
    return sorted({str(p["period"]["start"])[:4] for p in ctx.repo.find("projects") if (p.get("period") or {}).get("start")})


def year_flow(ctx, year: str) -> dict:
    year = str(year or ctx.clock.today()[:4])[:4]
    projs = [p for p in ctx.repo.find("projects", order_by="created_at") if str((p.get("period") or {}).get("start", ""))[:4] == year]
    users = {u["id"]: u for u in ctx.repo.find("users")}
    orgs = {o["id"]: o.get("name") or o["id"] for o in load_cfg(ctx.repo).get("orgs") or []}
    items = {k: {"k": k, "name": n, "alloc": 0, "projects": []} for k, n in B.AUTO_ITEMS}
    plist, people, depts = [], {}, {}
    for p in projs:
        rows = P.budget_rows(ctx, p)
        alloc = sum(r["alloc"] for r in rows)
        plist.append({"id": p["id"], "code": p["code"], "name": p["name"], "closed": bool(p.get("closed")), "alloc": alloc,
                      "start": p["period"]["start"], "end": p["period"]["end"]})
        for r in rows:
            if r["alloc"] > 0:                       # 그 프로젝트에 없는 항목(예전 4항목의 기타비용)·배정 0 은 넣지 않는다
                it = items.setdefault(r["k"], {"k": r["k"], "name": r["name"], "alloc": 0, "projects": []})
                it["alloc"] += r["alloc"]
                it["projects"].append({"id": p["id"], "code": p["code"], "name": p["name"], "alloc": r["alloc"]})
        roster, _ = P.roster_view(ctx, p)
        for r in roster:
            u = users.get(r["uid"]) or {}
            oid = (u.get("hr") or {}).get("org") or ""
            dname = orgs.get(oid) or NO_ORG
            pe = people.setdefault(r["uid"], {"uid": r["uid"], "name": r["name"], "dept": dname, "cost": 0, "projects": []})
            pe["cost"] += int(r["cost"])
            pe["projects"].append({"id": p["id"], "code": p["code"], "name": p["name"], "cost": int(r["cost"]), "role": r["role"]})
    for pe in people.values():
        d = depts.setdefault(pe["dept"], {"name": pe["dept"], "cost": 0, "people": []})
        d["cost"] += pe["cost"]
        d["people"].append(pe["uid"])
    its = [x for x in items.values() if x["alloc"] > 0]
    return {"year": year, "years": _years(ctx), "basis": "배정액 기준 · 착수일 연도 기준", "labor_basis": "투입 인력 계획 인건비 기준 · 착수일 연도 기준",
            "total": sum(x["alloc"] for x in its), "items": its, "projects": plist,
            "labor_total": sum(pe["cost"] for pe in people.values()),
            "depts": sorted(depts.values(), key=lambda d: -d["cost"]),
            "people": sorted(people.values(), key=lambda x: (x["dept"], -x["cost"]))}


def ledger(ctx, pid: str, user) -> dict:
    """예산 원장(읽기 전용): 항목·종류(spend 사용 / return 완료 정산 반납)·금액·사유·시각·참조. 권한은 프로젝트 상세와 같다."""
    p = P.guard_view(ctx, pid, user)
    rows = sorted(ctx.repo.find("budget_ledger", where={"pid": pid}), key=lambda x: str(x.get("t") or ""))
    out = [{"k": r["k"], "name": B.ALL_NAME.get(r["k"], r["k"]), "kind": r.get("kind"), "amount": int(r.get("amount") or 0),
            "reason": r.get("reason") or "", "t": r.get("t") or "", "ref": r.get("ref")} for r in rows]
    st = p.get("settle") or {}
    return {"pid": pid, "closed": bool(p.get("closed")), "rows": out, "budget": P.budget_rows(ctx, p),
            "returned": int(st.get("returned") or 0) if isinstance(st, dict) else 0}
