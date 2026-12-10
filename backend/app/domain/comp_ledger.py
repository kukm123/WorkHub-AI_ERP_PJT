"""보상휴가 원장: 적립(accrue)·사용(use) 이벤트의 합으로 잔여를 계산한다(값을 덮어쓰지 않음).
선입선출 차감, 발생 후 N개월차(기본 37)부터 소멸 = 적립일 + (N-1)개월. 연차 잔여 계산.
이벤트: {kind:'accrue', id, date, hours} / {kind:'use', lot:<accrue id>, date, hours}
출처: expireOf/lotsOf/compBal/useComp/annualLeft/addLeave 1153~1163행
구현 시점: Phase 3
"""
from app.domain.dates import add_months


def expire_of(date: str, months: int) -> str:
    return add_months(date, months - 1)


def lots(events: list) -> list:
    used = {}
    for e in events:
        if e["kind"] == "use":
            used[e["lot"]] = used.get(e["lot"], 0) + e["hours"]
    out = [{"id": e["id"], "date": e["date"], "hours": e["hours"], "used": round(used.get(e["id"], 0), 2)}
           for e in events if e["kind"] == "accrue"]
    return sorted(out, key=lambda l: (l["date"], l["id"]))


def balance(events: list, on: str, months: int) -> float:
    return round(sum(l["hours"] - l["used"] for l in lots(events) if expire_of(l["date"], months) > on), 2)


def plan_use(events: list, hours: float, on: str, months: int) -> list:
    """선입선출로 차감할 (lot id, 시간) 목록. 잔여 부족이면 ValueError."""
    need, plan = hours, []
    for l in lots(events):
        if expire_of(l["date"], months) <= on:
            continue
        k = min(l["hours"] - l["used"], need)
        if k > 1e-9:
            plan.append((l["id"], round(k, 2)))
            need -= k
        if need <= 1e-9:
            break
    if need > 1e-9:
        raise ValueError("보상휴가 잔여가 부족합니다(소멸분 제외).")
    return plan


def annual_left(hr: dict, leaves: list) -> float:
    taken = sum(l["hours"] for l in leaves if l["type"] == "연차") / 8
    return round((hr.get("leave") or 0) - taken, 2)
