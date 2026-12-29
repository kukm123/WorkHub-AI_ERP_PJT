"""
PJT 완료: 완료 조건 점검(4항목)·산출물 확인·강제 완료 사유, 완료 보고 승인 시 정산·인력 해제·읽기 전용 보관.
정산 규칙
- 인건비: 투입 인력의 기준 월 투입금 × 투입율 × 실제 투입 개월(착수일~정산 기준일)을 '인건비 정산'으로 사용 처리한다.
  이미 원장에 잡힌 인건비 사용보다 많을 때만 차액을 추가로 기록한다(인건비를 빼먹고 전액 반납되는 일을 막음).
- 그 밖의 항목: 원장(발주 승인)에 잡힌 사용액 기준. 잔여는 '완료 정산 반납'으로 기록한다. 인건비가 배정을 넘으면 반납 없음·초과 표시.
- 완료 보고가 결재 중인 동안에는 대화 외의 업무 처리(발주·할일·단계·실적 등)를 막아, 결재받은 숫자와 실제 정산이 같게 한다.
- 승인 시 남은 미처리 항목(요청 상태 발주·대기 제안·대기 단계 전환)은 '취소'로 닫는다.
구현 시점: Phase 5
"""
from app.audit import record
from app.domain import budget as B
from app.domain import close_check as C
from app.services import project_service as P


def settle_rows(ctx, p, upto: str) -> tuple[list, int, list, float]:
    """정산 기준일(upto)까지의 예산 행(인건비 정산 반영), 인건비 추가 사용액, 투입 인력(인건비), 총 M/M."""
    roster_now = [{**r, "to": r.get("to") or upto} for r in p["roster"]]   # 착수 전이면 to < from → 0개월
    roster, mm = P.roster_view(ctx, {**p, "roster": roster_now})
    labor_cost = sum(r["cost"] for r in roster)
    rows = P.budget_rows(ctx, p)
    extra = 0
    for r in rows:
        if r["k"] == "labor":
            extra = max(0, labor_cost - r["spent"])
            r["spent"] += extra
            r["left"] = r["alloc"] - r["spent"]
            r["pct"] = round(r["spent"] / r["alloc"] * 100, 1) if r["alloc"] else 0.0
            r["labor_settle"] = extra
    return rows, extra, roster, mm


def checklist(ctx, pid, user) -> dict:
    p = P.guard_view(ctx, pid, user)
    chk = C.checks(p["phases"], ctx.repo.find("tasks", where={"pid": pid}), ctx.repo.find("orders", where={"pid": pid}),
                   ctx.repo.find("proposals", where={"pid": pid}), p.get("metric") if p.get("stage_type") == "quant" else None,
                   ctx.repo.find("gates", where={"pid": pid}))
    upto = ctx.clock.today()
    rows, extra, roster, mm = settle_rows(ctx, p, upto)
    A, Sp = sum(r["alloc"] for r in rows), sum(r["spent"] for r in rows)
    live = live_close_doc(ctx, pid)
    lab = next(r for r in rows if r["k"] == "labor")
    labor = {"plan": sum(r["cost"] for r in roster), "alloc": lab["alloc"], "spent": lab["spent"], "settle": extra, "over": lab["spent"] > lab["alloc"]}
    return {"purchases": P.purchases_of(ctx, p), "labor": labor, "checks": chk, "all_ok": all(c["ok"] for c in chk),
            "deliverables": list(C.DELIVERABLES), "force_min": C.FORCE_MIN, "settle_date": upto,
            "budget": rows, "total": {"alloc": A, "spent": Sp, "left": max(0, A - Sp)}, "cost": B.cost_split(rows), "roster": roster, "mm": mm,
            "live_doc": live["id"] if live else None, "is_pm": P.acting_role(p, user) == "PM", "closed": bool(p.get("closed"))}


def live_close_doc(ctx, pid):
    return next((d for d in ctx.repo.find("approvals", where={"pid": pid, "kind": "close"}) if d["status"] == "결재 중"), None)


def commit(ctx, doc: dict, actor) -> dict:
    """완료 보고 최종 승인 후속: 인건비 정산·잔여 반납 기록, 미처리 항목 취소, 단계 모두 완료, 인력 해제(to=오늘), 읽기 전용 전환."""
    p = P.get_project(ctx, doc["pid"])
    today, at = ctx.clock.today(), P.now(ctx)
    upto = doc["payload"].get("settle_date") or today        # 정산 기준일 = 완료 보고 상신일(결재받은 숫자 그대로 확정)
    rows, extra, roster, mm = settle_rows(ctx, p, upto)
    if extra:
        ctx.repo.add("budget_ledger", {"pid": p["id"], "k": "labor", "kind": "spend", "amount": extra, "reason": "인건비 정산(투입 M/M)",
                                       "ref": doc["id"], "by": actor["id"], "t": at}, prefix="bl_")
    for r in rows:
        if r["left"] > 0:
            ctx.repo.add("budget_ledger", {"pid": p["id"], "k": r["k"], "kind": "return", "amount": r["left"], "reason": "완료 정산 반납",
                                           "ref": doc["id"], "by": actor["id"], "t": at}, prefix="bl_")
    # 미처리 항목 닫기
    n_ord = n_prop = n_gate = 0
    for o in ctx.repo.find("orders", where={"pid": p["id"], "status": "요청"}):
        ctx.repo.update("orders", o["id"], {"status": "취소", "decided_at": at, "cancel_reason": "프로젝트 완료"}); n_ord += 1
    for x in ctx.repo.find("proposals", where={"pid": p["id"], "status": "대기"}):
        ctx.repo.update("proposals", x["id"], {"status": "취소", "ref": "프로젝트 완료로 취소"}); n_prop += 1
    for g in ctx.repo.find("gates", where={"pid": p["id"], "status": "대기"}):
        ctx.repo.update("gates", g["id"], {"status": "취소", "decided_at": at}); n_gate += 1
    pu = P.purchases_of(ctx, p)
    A, Sp = sum(r["alloc"] for r in rows), sum(r["spent"] for r in rows)
    returned = sum(max(0, r["left"]) for r in rows)
    lab = next(r for r in rows if r["k"] == "labor")
    settle = {"labor": {"plan": sum(r["cost"] for r in roster), "alloc": lab["alloc"], "spent": lab["spent"], "settle": extra, "over": lab["spent"] > lab["alloc"]},
              "alloc": A, "spent": Sp, "returned": returned, "cost": B.cost_split(rows), "at": today, "settle_date": upto, "force": doc["payload"].get("force", ""), "doc": doc["no"],
              "items": [{"k": r["k"], "name": r["name"], "share": r["share"], "alloc": r["alloc"], "spent": r["spent"], "left": r["left"]} for r in rows],
              "purchases": {"plan": pu["plan_total"], "actual": pu["actual_total"], "extra": pu["extra_total"], "rows": len(pu["rows"])},
              "cancelled": {"orders": n_ord, "proposals": n_prop, "gates": n_gate}}
    p = ctx.repo.update("projects", p["id"], {
        "closed": True, "settle": settle, "phases": [{**x, "status": "완료"} for x in p["phases"]],
        "roster": [{**r, "to": r.get("to") or upto} for r in p["roster"]], "closed_at": at})
    cancel = [f"{n} {k}" for n, k in ((n_ord, "발주 요청"), (n_prop, "제안"), (n_gate, "단계 전환")) if n]
    P.sys(ctx, p["id"], f"프로젝트 완료 처리 · 인건비 정산 {P.won(lab['spent'])} · 잔여 예산 {P.won(returned)} 반납 · 투입 인력 해제"
          + (f" · 미처리 취소: {', '.join(c.split(' ', 1)[1] + ' ' + c.split(' ', 1)[0] + '건' for c in cancel)}" if cancel else "")
          + " · 방은 읽기 전용으로 보관됩니다")
    record(ctx, actor, "PJT 완료·정산", P.target(p), f"{doc['no']} · 배정 {A:,} · 사용 {Sp:,}(인건비 정산 {extra:,} 포함) · 반납 {returned:,}원"
           + (f" · 강제 완료: {settle['force']}" if settle["force"] else ""))
    return p
