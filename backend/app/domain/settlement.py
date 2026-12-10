"""주간 마감 결과를 이벤트로 변환: 보상휴가 적립 이벤트 또는 연장수당 항목. (멱등 처리는 서비스에서 키로 보장)
출처: closeWeek 1143~1151행
구현 시점: Phase 3
"""
import math

from app.domain.weekcalc import round_half_up

COMP_UNIT = 15      # 보상휴가는 15분 단위로 적립, 15분 미만은 절사


def floor_unit(minutes: float) -> float:
    """분 → 15분 단위 절사 후 시간(예: 494분(8시간 14분) → 8.0, 495분 → 8.25)."""
    return math.floor(minutes / COMP_UNIT + 1e-9) * COMP_UNIT / 60


def settle_week(cfg, week: dict) -> dict:
    ot = cfg["ot"]
    mult, bm = ot["mult"], ot["band"]["mult"]
    accruals, pays = [], []
    if week["mode"] == "comp":
        by = {}
        for o in week["ots"]:
            by[o["day"]] = by.get(o["day"], 0) + (o["m15"] * mult + o["m20"] * bm)
        for d, mins in sorted(by.items()):
            h = floor_unit(mins)
            if h > 0:
                accruals.append({"date": d, "hours": round(h, 2)})
    else:
        for o in week["ots"]:
            amt = round_half_up(floor_unit(o["m15"] * mult + o["m20"] * bm) * week["wage"]["w"])      # 연장수당도 15분 단위 절삭
            if amt > 0:
                pays.append({"day": o["day"], "month": o["day"][:7], "amount": amt, "min": week["wage"]["min"]})
    return {"mode": week["mode"], "wh": week["wh"], "amount": week["amount"], "accruals": accruals, "pays": pays}
