"""
관리자 대시보드(전사 관리자·소유자 전용): 근태 · 매출/수주 · PJT · 재고 한 화면 요약.
- 근태·PJT: 실제 데이터 집계(오늘 출근 현황, 확인 대기, 최근 7일 출근 추이 / 진행·완료 PJT, 예산 소진, 승인 대기).
- 매출/수주·재고: 아직 연동 시스템이 없어 **더미 데이터**(demo: true). ERP·재고 시스템 연동 시 이 함수만 바꾼다.
구현 시점: 계획 외(관리 대시보드 1차)
"""
from fastapi import APIRouter, Depends

from app.auth.roles import admin_or_owner, get_ctx
from app.domain.dates import add_days, dow_of
from app.services import project_service as P

router = APIRouter(prefix="/admin")
IN_KINDS = ("in", "dirIn", "field")


def _attendance(ctx) -> dict:
    today = ctx.clock.today()
    users = [u for u in ctx.repo.find("users") if u["status"] == "active"]
    ids = {u["id"] for u in users}
    punches = [p for p in ctx.repo.find("punches") if p["uid"] in ids and p["status"] != "반려"]
    present = {p["uid"] for p in punches if p["t"][:10] == today and p["kind"] in IN_KINDS}
    on_leave = {l["uid"] for l in ctx.repo.find("leaves", {"date": today}) if l["uid"] in ids}
    field = {p["uid"] for p in punches if p["t"][:10] == today and p["kind"] == "field"}
    week = []
    for i in range(6, -1, -1):
        d = add_days(today, -i)
        week.append({"date": d, "dow": "일월화수목금토"[dow_of(d)], "present": len({p["uid"] for p in punches if p["t"][:10] == d and p["kind"] in IN_KINDS})})
    flags = sum(1 for f in ctx.repo.find("punch_flags") if (ctx.repo.get("punches", f["id"]) or {}).get("reviewed") is False)
    return {
        "date": today, "total": len(users), "present": len(present), "field": len(field), "leave": len(on_leave - present),
        "absent": max(0, len(users) - len(present) - len(on_leave - present)),
        "wait": len(ctx.repo.find("punches", {"status": "확인대기"})), "flags": flags,
        "ot_wait": len(ctx.repo.find("ot_requests", {"status": "대기"})), "week": week,
    }


def _pjt(ctx) -> dict:
    rows, alloc, spent = [], 0, 0
    for p in ctx.repo.find("projects", order_by="created_at", desc=True):
        b = P.budget_rows(ctx, p)
        A, S = sum(r["alloc"] for r in b), sum(r["spent"] for r in b)
        if not p.get("closed"):
            alloc, spent = alloc + A, spent + S
        pend = (sum(1 for o in ctx.repo.find("orders", {"pid": p["id"], "status": "요청"}))
                + sum(1 for g in ctx.repo.find("gates", {"pid": p["id"], "status": "대기"}))
                + sum(1 for x in ctx.repo.find("proposals", {"pid": p["id"], "status": "대기"})))
        rows.append({"id": p["id"], "code": p["code"], "name": p["name"], "client": p["client"], "closed": bool(p.get("closed")),
                     "phase": P.phase_now(p), "pct": round(S / A * 100) if A else 0, "alloc": A, "spent": S, "pending": pend,
                     "hot": any(r["alloc"] and r["spent"] / r["alloc"] >= 0.8 for r in b), "end": p["period"]["end"]})
    docs = ctx.repo.find("approvals", {"status": "결재 중"})
    return {"open": sum(1 for r in rows if not r["closed"]), "closed": sum(1 for r in rows if r["closed"]),
            "alloc": alloc, "spent": spent, "approvals": len(docs), "rows": rows}


def _sales_dummy(today: str) -> dict:
    """더미: 최근 6개월 매출·수주(백만원), 수주 파이프라인."""
    y, m = int(today[:4]), int(today[5:7])
    months = []
    sales = [182, 205, 168, 231, 247, 219]
    orders = [240, 190, 275, 210, 320, 260]
    for i in range(6):
        mm, yy = m - 5 + i, y
        while mm <= 0:
            mm, yy = mm + 12, yy - 1
        months.append({"month": f"{yy}-{mm:02d}", "sales": sales[i], "orders": orders[i]})
    return {"demo": True, "unit": "백만원", "months": months, "target": 2600, "ytd": 2410,
            "pipeline": [{"stage": "제안", "n": 7, "amount": 860}, {"stage": "협상", "n": 4, "amount": 540}, {"stage": "계약 직전", "n": 2, "amount": 310}],
            "top": [{"client": "한빛유통", "amount": 480}, {"client": "대성건설", "amount": 350}, {"client": "대한물류", "amount": 200}]}


def _stock_dummy() -> dict:
    """더미: 주요 품목 재고(현재·안전재고), 최근 입출고."""
    items = [("개발 서버 (R760)", "대", 3, 2), ("현장 점검 태블릿", "대", 4, 10), ("네트워크 스위치 48P", "대", 6, 4),
             ("UTP 케이블 CAT6", "롤", 12, 10), ("SSD 2TB", "개", 1, 5), ("노트북 (개발용)", "대", 5, 3)]
    rows = [{"item": n, "unit": u, "qty": q, "safety": s, "low": q < s} for n, u, q, s in items]
    return {"demo": True, "rows": rows, "low": sum(1 for r in rows if r["low"]),
            "moves": [{"date": "11/26", "item": "개발 서버 (R760)", "kind": "입고", "qty": 2}, {"date": "11/25", "item": "SSD 2TB", "kind": "출고", "qty": 3},
                      {"date": "11/24", "item": "현장 점검 태블릿", "kind": "출고", "qty": 6}]}


@router.get("/dashboard")
def dashboard(ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return {"now": ctx.clock.now().isoformat(), "attendance": _attendance(ctx), "pjt": _pjt(ctx),
            "sales": _sales_dummy(ctx.clock.today()), "stock": _stock_dummy()}
