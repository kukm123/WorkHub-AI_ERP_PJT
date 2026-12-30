"""
PJT 발주: 요청 → (PM) 승인·예산 차감 / 반려 → 입고. 예산은 원장(budget_ledger, 추가 전용)으로만 차감한다.
- 요청: budget 제안 이상(구매·PL·PM). 승인·반려: budget 승인(PM). 입고: budget 제안 이상.
- 발주 예산 항목 기본값은 재료/장비비(결정 9번). 구매 계획(주요 장비·품목)과 연결되면(plan) 결산에서 계획 대비 실제로 집계한다. 잔여보다 크면 승인 불가(422). 80% 를 처음 넘으면 경고 메시지.
구현 시점: Phase 5
"""
from app.audit import record
from app.domain import budget as B
from app.errors import bad_request, conflict, not_found, unprocessable
from app.services import project_service as P


def create(ctx, pid, user, f: dict, by_proposal=False) -> dict:
    p = P.guard_write(ctx, pid, user, "budget", "approve" if by_proposal else "propose", "발주 요청")
    plans = p.get("purchases") or []
    plan = f.get("plan") or None
    if plan:                                    # 구매 계획에서 바로 발주: 비어 있는 값은 계획 값으로 채운다
        pl = next((x for x in plans if x["id"] == plan), None)
        if not pl:
            raise bad_request("구매 계획 품목을 찾을 수 없습니다.")
        f = {**f, "item": f.get("item") or pl["item"], "qty": f.get("qty") or pl["qty"], "price": f.get("price") or pl["price"], "cat": f.get("cat") or pl["cat"]}
    item = (f.get("item") or "").strip()[:60]
    try:
        qty, price = int(f.get("qty") or 1), int(f.get("price") or 0)
    except (TypeError, ValueError):
        raise bad_request("수량·단가는 숫자로 입력하세요.")
    plan = plan or B.match_plan(plans, item)      # 품목명이 계획과 같으면 자동 연결(결산에 계획 대비 실제로 집계)
    cat = f.get("cat") or next((x["cat"] for x in plans if x["id"] == plan), None) or "mat"   # 연결된 계획의 예산 항목을 따른다
    if not item:
        raise bad_request("품목을 입력하세요.")
    if not (1 <= qty <= 100000) or not (1 <= price <= 10_000_000_000):
        raise bad_request("수량(1 이상)과 단가(1원 이상)를 확인하세요.")
    if cat not in B.ORDER_CATS:
        raise bad_request("예산 항목이 올바르지 않습니다.")
    row = next((r for r in p.get("budget") or [] if r["k"] == cat), None)     # v5.7a 그 프로젝트에 배정된 항목만(예전 4항목 결의에는 기타비용 행이 없다)
    if not row or int(row.get("alloc") or 0) <= 0:
        raise bad_request(f"이 프로젝트에는 {B.ALL_NAME.get(cat, cat)} 예산이 없습니다. 배정된 예산 항목을 고르세요.", "no_budget_item")
    th = P._thread(p, f.get("th") or "main")
    o = ctx.repo.add("orders", {"pid": pid, "th": th, "item": item, "qty": qty, "price": price, "amount": qty * price, "cat": cat, "plan": plan,
                                "status": "요청", "by": user["id"], "t": P.now(ctx)}, prefix="od_")
    P.post(ctx, pid, th, "bot", "card", card={"type": "order", "id": o["id"]})
    return o


def _get(ctx, oid):
    o = ctx.repo.get("orders", oid)
    if not o:
        raise not_found("발주를 찾을 수 없습니다.")
    return o


def approve(ctx, oid, user) -> dict:
    o = _get(ctx, oid)
    p = P.guard_write(ctx, o["pid"], user, "budget", "approve", "발주 승인")
    with ctx.repo.atomic():
        o = _get(ctx, oid)
        if o["status"] != "요청":
            raise conflict("이미 처리된 발주입니다.")
        row = next((r for r in P.budget_rows(ctx, p) if r["k"] == o["cat"]), None)
        if not row:                              # 예산 행이 없는 예전 발주: 서버 오류 대신 이유를 알린다
            raise unprocessable(f"이 프로젝트에는 {B.ALL_NAME.get(o['cat'], o['cat'])} 예산이 없어 승인할 수 없습니다. 반려하고 배정된 항목으로 다시 요청하세요.", "no_budget_item")
        if not B.can_spend(row["alloc"], row["spent"], o["amount"]):
            raise unprocessable(f"{row['name']} 잔여 예산({P.won(row['left'])})이 발주금액({P.won(o['amount'])})보다 적습니다.", "budget_short")
        ctx.repo.add("budget_ledger", {"pid": p["id"], "k": o["cat"], "kind": "spend", "amount": o["amount"], "reason": "발주 승인",
                                       "ref": oid, "by": user["id"], "t": P.now(ctx)}, prefix="bl_")
        o = ctx.repo.update("orders", oid, {"status": "승인완료", "decided_by": user["id"], "decided_at": P.now(ctx)})
        after = row["spent"] + o["amount"]
        P.sys(ctx, p["id"], f"발주 승인 · {o['item']} {P.won(o['amount'])} → {row['name']} 차감 (잔여 {P.won(row['alloc'] - after)})", o["th"], ref={"type": "order", "id": oid})
        if B.crossed_warn(row["alloc"], row["spent"], after) and not (p.get("warned") or {}).get(o["cat"]):
            ctx.repo.update("projects", p["id"], {"warned": {**(p.get("warned") or {}), o["cat"]: True}})
            P.sys(ctx, p["id"], f"예산 경고 · {row['name']} 소진율 {round(after / row['alloc'] * 100)}% (임계치 80% 초과)", o["th"], True, ref={"type": "order", "id": oid})
        record(ctx, user, "발주 승인·예산 차감", P.target(p), f"{o['item']} {o['qty']}×{o['price']:,} = {o['amount']:,}원 · {row['name']}")
    return o


def reject(ctx, oid, user) -> dict:
    o = _get(ctx, oid)
    p = P.guard_write(ctx, o["pid"], user, "budget", "approve", "발주 반려")
    if o["status"] != "요청":
        raise conflict("이미 처리된 발주입니다.")
    o = ctx.repo.update("orders", oid, {"status": "반려", "decided_by": user["id"], "decided_at": P.now(ctx)})
    P.sys(ctx, p["id"], f"발주 반려 · {o['item']}", o["th"], ref={"type": "order", "id": oid})
    return o


def receive(ctx, oid, user) -> dict:
    o = _get(ctx, oid)
    p = P.guard_write(ctx, o["pid"], user, "budget", "propose", "입고 처리")
    if o["status"] != "승인완료":
        raise conflict("승인된 발주만 입고 처리할 수 있습니다.")
    o = ctx.repo.update("orders", oid, {"status": "입고완료", "received_by": user["id"], "received_at": P.now(ctx)})
    P.sys(ctx, p["id"], f"입고 완료 · {o['item']}", o["th"], ref={"type": "order", "id": oid})
    return o
