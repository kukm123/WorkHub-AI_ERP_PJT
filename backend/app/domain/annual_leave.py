"""연차·월차 부여 규칙과 선입선출 원장 계산(순수 함수).

부여 규칙(DEFAULTS 는 관리자가 설정, FIXED 는 법정 고정값)
- 입사일 기준(hire): 입사 만 1년이 되는 날 연차 15일. 이후 매 입사 기념일마다 부여하며 근속 3년차부터 2년마다 1일 가산(최대 25일).
- 회계연도 기준(fiscal): 입사 만 1년 도달일에 첫 부여(15일), 이후는 직전 부여일 뒤 1년이 지난 첫 회계연도 시작일(기본 01-01)에 부여. 공백 없이 같은 해 중복 부여도 없음.
- 월차: 입사 1년 미만 직원은 입사일 이후 만 1개월마다(최대 11회) 직전 1개월 출근율이 기준(기본 80%) 이상이면 1일 부여.
- 원장: 부여(grant)·사용(use)·상계(offset) 이벤트의 합. 올해·1년 전·2년 전(carryYears=3) 부여분까지 선입선출로 사용하고, 기간이 지난 분은 소멸.
- 선사용: 잔여가 모자라면 한도(advanceMax) 안에서 먼저 쓰고(lot=None 사용), 다음 부여가 생길 때 그 부여분에서 자동 상계한다.
구현 시점: Phase 3
"""
from datetime import date

from app.domain.dates import add_days, add_months, add_years, dow_of, safe_date

DEFAULTS = {
    "basis": "hire",            # hire(입사일) | fiscal(회계연도)
    "fiscalStart": "01-01",     # 회계연도 시작(MM-DD)
    "accrualFrom": "2026-01-01",  # 이 날짜 이후에 발생하는 부여부터 자동 생성(그 전 잔여는 '기초 이월'로 입력)
    "monthlyThreshold": 80,     # 월차 출근율 기준(%)
    "advanceMax": 15,           # 선사용 한도(일)
}
# 법정 고정값(설정 불가): 임금채권 소멸시효 3년 보관, 만 1년 15일 + 3년차부터 2년마다 +1일(최대 25일)
FIXED = {"carryYears": 3, "baseDays": 15, "extraEveryYears": 2, "maxDays": 25}


def merged(rules: dict | None) -> dict:
    return {**DEFAULTS, **(rules or {}), **FIXED}


def full_years(hire: str, on: str) -> int:
    h, o = date.fromisoformat(hire), date.fromisoformat(on)
    return max(0, o.year - h.year - ((o.month, o.day) < (h.month, h.day)))


def entitled_days(n: int, r: dict) -> int:
    """n = 입사 후 채운 연수(1 이상). 1·2년차 15일, 3년차부터 2년마다 +1, 최대 maxDays."""
    if n < 1:
        return 0
    return min(r["maxDays"], r["baseDays"] + (n - 1) // r["extraEveryYears"])


def candidates(hire: str, horizon: str, r: dict) -> list:
    """accrualFrom 이상, horizon 이하에 발생하는 부여 후보(월차는 출근율 평가 필요)."""
    out, start = [], r["accrualFrom"]
    for k in range(1, 12):
        d = add_months(hire, k)
        if d > horizon:
            break
        if d >= start:
            out.append({"key": f"m{k}", "kind": "monthly", "date": d, "days": 1, "label": f"월차({k}개월차)",
                        "period": (add_months(hire, k - 1), add_days(d, -1))})
    if r["basis"] == "hire":
        n = 1
        while n < 80:
            d = add_years(hire, n)
            if d > horizon:
                break
            if d >= start:
                out.append({"key": f"a{n}", "kind": "annual", "date": d, "days": entitled_days(n, r), "label": f"연차(입사 {n}주년)"})
            n += 1
    else:
        # 회계연도 기준: 1년 도달일에 첫 부여(15일)로 공백을 막고, 이후는 회계연도 시작일에 맞춘다.
        # 다음 부여는 직전 부여일 뒤 1년이 지난 첫 회계연도 시작일에 한다(같은 해에 두 번 주지 않음). 근속연수는 그 날짜 기준.
        first = add_years(hire, 1)
        if start <= first <= horizon:
            out.append({"key": "a1", "kind": "annual", "date": first, "days": entitled_days(1, r), "label": "연차(입사 1주년)"})
        mm, dd = (int(x) for x in r["fiscalStart"].split("-"))
        prev = first
        for y in range(int(hire[:4]), int(horizon[:4]) + 1):
            f = safe_date(y, mm, dd)
            if f <= prev or f > horizon or f < add_years(prev, 1):
                continue
            n = full_years(hire, f)
            prev = f                                  # 기준일 이전(자동 부여 시작일 전)도 일정은 이어 가되, 기록은 시작일 이후만
            if f >= start:
                out.append({"key": f"f{y}", "kind": "annual", "date": f, "days": entitled_days(n, r), "label": f"연차({y}년 회계연도, 근속 {n}년)"})
    return sorted(out, key=lambda c: (c["date"], c["kind"]))


def upcoming(hire: str, today: str, r: dict):
    """오늘 이후 첫 부여 예정(없으면 None)."""
    for c in candidates(hire, add_years(today, 2), r):
        if c["date"] > today:
            return c
    return None


def attendance_rate(holidays, start: str, end: str, worked_days: set, leave_days: set) -> tuple:
    """(출근율 %, 소정근로일 수, 출근일 수). 휴가일은 출근으로 본다. 소정근로일이 없으면 100%."""
    sched = att = 0
    d = start
    while d <= end:
        if 1 <= dow_of(d) <= 5 and d not in holidays:
            sched += 1
            if d in worked_days or d in leave_days:
                att += 1
        d = add_days(d, 1)
    return (100.0 if sched == 0 else att / sched * 100), sched, att


# ---------- 원장 ----------
def lots(events: list, on: str, carry_years: int) -> list:
    used = {}
    for e in events:
        if e["kind"] in ("use", "offset") and e.get("lot"):
            used[e["lot"]] = used.get(e["lot"], 0) + e["days"]
    out = []
    for e in events:
        if e["kind"] != "grant":
            continue
        exp = add_years(e["date"], carry_years)
        u = round(used.get(e["id"], 0), 4)
        valid = e["date"] <= on < exp
        out.append({"id": e["id"], "date": e["date"], "days": e["days"], "label": e.get("label", ""), "used": u,
                    "left": round(e["days"] - u, 4) if valid else 0, "expire": exp, "valid": valid,
                    "lost": 0 if valid else round(max(0, e["days"] - u), 4) if on >= exp else 0})
    return sorted(out, key=lambda l: (l["date"], l["id"]))


def debt(events: list) -> float:
    """선사용(lot 없는 사용) 중 아직 상계되지 않은 일수."""
    adv = sum(e["days"] for e in events if e["kind"] == "use" and not e.get("lot"))
    off = sum(e["days"] for e in events if e["kind"] == "offset")
    return round(max(0.0, adv - off), 4)


def balance(events: list, on: str, carry_years: int) -> float:
    return round(sum(l["left"] for l in lots(events, on, carry_years)) - debt(events), 4)


def plan_use(events: list, days: float, on: str, carry_years: int, advance_max: float) -> tuple:
    """선입선출 사용 계획: ([(lot id, 일수)], 선사용 일수). 선사용이 한도를 넘으면 ValueError."""
    need, plan = days, []
    for l in lots(events, on, carry_years):
        if not l["valid"] or l["left"] <= 1e-9:
            continue
        k = min(l["left"], need)
        plan.append((l["id"], round(k, 4)))
        need -= k
        if need <= 1e-9:
            need = 0
            break
    adv = round(need, 4)
    if adv > 1e-9 and debt(events) + adv > advance_max + 1e-9:
        raise ValueError(f"연차 잔여가 부족합니다(선사용 한도 {advance_max:g}일, 현재 선사용 {debt(events):g}일).")
    return plan, adv
