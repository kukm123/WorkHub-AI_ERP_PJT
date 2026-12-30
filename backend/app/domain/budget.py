"""
예산 항목 배분, 원장 합산(사용액), 발주 승인 시 차감 가능 검사, 80% 경고(항목별 1회).
금액 단위는 원(정수). 원장은 추가 전용이며 kind='spend'(사용)·'return'(정산 반납)만 쓴다.
출처: approveOrder/checkBudget 295~301, 588~596행
구현 시점: Phase 5
"""
ITEMS = (("labor", "인건비"), ("out", "외주비"), ("mat", "재료/장비비"), ("ovh", "제경비"))
ITEM_NAME = dict(ITEMS)
# 자동 산정(v4.59)은 기타비용을 더한다. 예전 결의(4항목)는 ITEMS 그대로다.
AUTO_ITEMS = (("labor", "인건비"), ("out", "외주비"), ("mat", "재료/장비비"), ("etc", "기타비용"), ("ovh", "제경비"))
ALL_NAME = dict(AUTO_ITEMS)        # 이름 표시용(기타비용 포함)
# v5.7a 발주·구매 계획에 쓸 수 있는 예산 항목. 인건비는 예전부터 서버가 받아 왔으므로 그대로 두고(화면 양식에는 없음) 기타비용을 더한다.
ORDER_CATS = frozenset(ALL_NAME)
OVH_RATE = 12          # 제경비 = 총액의 12%. 총액 = 직접비 / 0.88
WARN = 0.8


def split_errors(split: dict) -> list:
    e = []
    vals = [split.get(k) for k, _ in ITEMS]
    if any(not isinstance(v, int) or v < 0 or v > 100 for v in vals):
        e.append("예산 배분 비율은 0~100 사이 정수로 입력하세요.")
    elif sum(vals) != 100:
        e.append(f"예산 배분 합계가 {sum(vals)}%입니다. 100%로 맞추세요.")
    return e


def compose(labor: int, purchase: int, out_cost: int, etc_cost: int) -> dict:
    """인건비 + 매입 합계 + 외주비 + 기타비용 에 제경비 12%를 붙여 총액을 만든다.
    제경비 = 총액의 12% 가 되도록 총액 = 직접비 / 0.88 (원 단위 반올림). 직접비가 0이면 총액도 0."""
    parts = {"labor": labor, "mat": purchase, "out": out_cost, "etc": etc_cost}
    if any(not isinstance(v, int) or v < 0 for v in parts.values()):
        raise ValueError("비용은 0 이상의 정수(원)입니다.")
    direct = sum(parts.values())
    total = 0 if direct == 0 else (direct * 100 + 44) // 88
    parts["ovh"] = total - direct
    return {"total": total, "amounts": parts}


def from_amounts(amounts: dict) -> list:
    """자동 산정 금액을 예산 행으로. 비율은 금액/총액(소수 1자리)."""
    total = sum(int(amounts.get(k, 0)) for k, _ in AUTO_ITEMS)
    rows = []
    for k, name in AUTO_ITEMS:
        alloc = int(amounts.get(k, 0))
        pct = round(alloc / total * 100, 1) if total else 0.0
        rows.append({"k": k, "name": name, "pct": pct, "alloc": alloc})
    return rows


def total_of(f: dict) -> int:
    """결의 총액(원). 자동 산정이면 항목 합, 아니면 백만원 예산 × 1,000,000."""
    amounts = f.get("amounts")
    if isinstance(amounts, dict):
        return sum(int(amounts.get(k, 0)) for k, _ in AUTO_ITEMS)
    return int(f["budget"]) * 1_000_000


def allocate(total_won: int, split: dict) -> list:
    """총액을 결의서 비율대로 나눈다(pct 보관). 반올림 차이는 마지막 비율이 0이 아닌 항목에 몰아 합계를 총액과 맞춘다."""
    rows = [{"k": k, "name": n, "pct": split.get(k, 0), "alloc": total_won * split.get(k, 0) // 100} for k, n in ITEMS]
    diff = total_won - sum(r["alloc"] for r in rows)
    if diff:
        last = next((r for r in reversed(rows) if split.get(r["k"], 0) > 0), rows[0])
        last["alloc"] += diff
    return rows


def spent_by(ledger: list) -> dict:
    out = {k: 0 for k, _ in ITEMS}
    for e in ledger:
        if e.get("kind") == "spend":
            out[e["k"]] = out.get(e["k"], 0) + int(e["amount"])
    return out


def rows(budget: list, ledger: list) -> list:
    sp = spent_by(ledger)
    return [{**b, "spent": sp.get(b["k"], 0), "left": b["alloc"] - sp.get(b["k"], 0),
             "pct": round(sp.get(b["k"], 0) / b["alloc"] * 100, 1) if b["alloc"] else 0.0} for b in budget]


def cost_split(rows_: list) -> dict:
    """총비용과 실제 집행 비용(v5.6). 내부 인건비는 현금이 나가지 않는 비용이라 실제 집행에서 뺀다. 제경비는 넣는다.
    - total: 총비용(배정 합, 내부 인건비·제경비 포함) · labor: 내부 인건비 배정 · cash: 실제 집행 계획 = total − labor
    - spent: 원장 사용 합 · cash_spent: 원장 사용 중 인건비(완료 정산의 인건비 정산 포함)를 뺀 실제 집행"""
    total = sum(int(r["alloc"]) for r in rows_)
    labor = sum(int(r["alloc"]) for r in rows_ if r["k"] == "labor")
    spent = sum(int(r.get("spent", 0)) for r in rows_)
    labor_spent = sum(int(r.get("spent", 0)) for r in rows_ if r["k"] == "labor")
    return {"total": total, "labor": labor, "cash": total - labor, "spent": spent, "labor_spent": labor_spent, "cash_spent": spent - labor_spent}


def mm_text(v) -> str:
    """M/M 표기: 소수 둘째 자리까지(0.25 → '0.25', 1 → '1.00'). 화면마다 같은 자리로 맞춘다."""
    return f"{float(v) + 1e-9:.2f}"


def can_spend(alloc: int, spent: int, amount: int) -> bool:
    return amount > 0 and spent + amount <= alloc


def crossed_warn(alloc: int, before: int, after: int) -> bool:
    """이번 차감으로 80% 선을 처음 넘었는지."""
    return alloc > 0 and before / alloc < WARN <= after / alloc


def hot(rows_: list) -> list:
    return [r for r in rows_ if r["alloc"] and r["spent"] / r["alloc"] >= WARN]


def pct_of(budget: list) -> dict:
    """항목별 결의 비율(%). 예전 데이터처럼 pct 가 없으면 배정액으로 계산한다."""
    tot = sum(b["alloc"] for b in budget) or 1
    return {b["k"]: b.get("pct", round(b["alloc"] / tot * 100, 1)) for b in budget}


# ---------- 구매/매입품(주요 장비·품목) 계획 ----------
PURCHASE_MAX = 30
DONE_ORDER = ("승인완료", "입고완료")


def purchase_errors(rows: list, alloc_by: dict) -> list:
    e = []
    if len(rows) > PURCHASE_MAX:
        return [f"구매 계획은 {PURCHASE_MAX}건까지 넣을 수 있습니다."]
    for i, r in enumerate(rows, 1):
        item = (r.get("item") or "").strip()
        if not item or len(item) > 60:
            e.append(f"구매 계획 {i}번: 품목명을 입력하세요(60자 이내).")
        if not isinstance(r.get("qty"), int) or not (1 <= r["qty"] <= 100000):
            e.append(f"구매 계획 {i}번: 수량은 1 이상 정수입니다.")
        if not isinstance(r.get("price"), int) or not (1 <= r["price"] <= 10_000_000_000):
            e.append(f"구매 계획 {i}번: 단가(원)를 입력하세요.")
        if r.get("cat", "mat") not in ORDER_CATS:
            e.append(f"구매 계획 {i}번: 예산 항목이 올바르지 않습니다.")
    if e:
        return e
    by = {}
    for r in rows:
        by[r.get("cat", "mat")] = by.get(r.get("cat", "mat"), 0) + r["qty"] * r["price"]
    for k, v in by.items():
        if v > alloc_by.get(k, 0):
            e.append(f"{ALL_NAME.get(k, k)} 구매 계획 합계({v:,}원)가 배정액({alloc_by.get(k, 0):,}원)보다 큽니다.")
    return e


def match_plan(purchases: list, item: str):
    """발주 품목명이 구매 계획 품목과 같으면(공백·대소문자 무시) 그 계획 id."""
    key = "".join((item or "").split()).lower()
    return next((p["id"] for p in purchases if "".join(p["item"].split()).lower() == key), None)


def purchase_summary(purchases: list, orders: list) -> dict:
    """계획 대비 실제: 계획별 승인·입고 금액, 진행 상태, 계획 외 발주. 반려 발주는 제외."""
    rows = []
    for p in purchases:
        mine = [o for o in orders if o.get("plan") == p["id"] and o["status"] != "반려"]
        done = [o for o in mine if o["status"] in DONE_ORDER]
        actual = sum(o["amount"] for o in done)
        plan_amt = p["qty"] * p["price"]
        st = "미발주" if not mine else "입고 완료" if mine and all(o["status"] == "입고완료" for o in mine) else "승인" if done else "발주 요청"
        rows.append({**p, "plan_amt": plan_amt, "actual": actual, "actual_qty": sum(o["qty"] for o in done), "diff": plan_amt - actual,
                     "status": st, "orders": len(mine)})
    extra = [o for o in orders if not o.get("plan") and o["status"] in DONE_ORDER]
    return {"rows": rows, "plan_total": sum(r["plan_amt"] for r in rows), "actual_total": sum(r["actual"] for r in rows),
            "extra": [{"item": o["item"], "qty": o["qty"], "amount": o["amount"], "cat": o["cat"], "status": o["status"]} for o in extra],
            "extra_total": sum(o["amount"] for o in extra)}
