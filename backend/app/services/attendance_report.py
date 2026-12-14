"""my AI 근무 기록 카드(v4.91): 오늘 · 이번 주 · 이번 달 근무를 시계열로 묶어 돌려준다(본인 것만).
- 오늘: 그날 기록(시각·종류·장소)과 지금까지 근무시간. 출근 중이면 마지막 출근부터 지금까지를 더한다.
- 이번 주: 월~오늘 하루별 출근~퇴근 시각·근무시간·외근지·휴가.
- 이번 달: 1~10일 · 11~20일 · 21일~말일 구간별 근무시간·근무일·외근지·휴가일(오늘까지).
근무시간은 주간 계산(weekcalc: 휴게 제외·외근 구간 포함)과 같은 값을 쓴다. 단 아직 근무 중인 오늘은 실제로 흐른 시간(v4.92:
외근일이면 주간 계산이 근로제도 근무 구간을 통째로 넣어 1시간 일해도 8시간으로 보였다).
장소 이름은 거래처 → 사업장 반경 안이면 사업장(짧게: '사업장_본사' → '본사') → 그 밖은 '미등록지'. 오늘 기록에는 좌표도 준다(눌러서 지도).
구현 시점: v4.91
"""
import calendar
from datetime import datetime

from app.domain import punch_rules as pr
from app.domain.dates import KST, add_days, dow_of, monday_of, ymd
from app.domain.regime import radius_of
from app.errors import bad_request
from app.services import attendance_service as att
from app.services.settings_service import load_cfg

DOW = "일월화수목금토"
SCOPES = ("today", "week", "month")


def _hm(minute):
    if minute is None:
        return None
    return f"{(minute // 60) % 24:02d}:{minute % 60:02d}"


def _live(p) -> bool:
    return p["status"] != "반려" and not p.get("cancelled")


UNREG = "미등록지"


def short_site(name: str) -> str:
    """'사업장_본사' → '본사' (카드에는 짧게)"""
    n = str(name or "").strip()
    for pre in ("사업장_", "사업장 ", "사업장-"):
        if n.startswith(pre) and len(n) > len(pre):
            return n[len(pre):]
    return n or "사업장"


def place_of(p: dict, rad) -> str:
    if p.get("client_name"):
        return p["client_name"]
    if p.get("time_only"):
        return "시간만 기록"
    if p.get("dist") is not None and rad is not None and p["dist"] <= rad:
        return short_site(p.get("site_name"))
    return UNREG


def elapsed_today(ps: list, today: str, now) -> int:
    """오늘 실제로 흐른 근무 분(출근~퇴근 짝 + 아직 근무 중이면 마지막 출근부터 지금까지).
    주간 계산(weekcalc)은 외근일에 근로제도 근무 구간을 통째로 넣으므로, 근무 중인 오늘은 이 값을 보여 준다(v4.92)."""
    mine = sorted((p for p in ps if _live(p) and p["kind"] != "field"), key=lambda p: p["t"])
    start = datetime.fromisoformat(today + "T00:00:00").replace(tzinfo=KST)
    total, cur = 0, None
    for p in mine:
        if p["t"] > now:
            break
        if p["kind"] in ("in", "dirIn"):
            cur = p["t"]
        elif cur is not None:
            if p["t"] >= start:
                total += int((p["t"] - max(cur, start)).total_seconds() // 60)
            cur = None
    if cur is not None:
        total += int((now - max(cur, start)).total_seconds() // 60)
    return max(0, total)


def _week_rows(ctx, cfg, user, start: str, end: str) -> list:
    """start~end(포함) 날짜의 주간 계산 행(월요일 단위로 계산해 이어 붙인다)."""
    rows, mon = [], monday_of(start)
    while mon <= end:
        rows += [r for r in att.calc_week(ctx, cfg, user, mon)["rows"] if start <= r["day"] <= end]
        mon = add_days(mon, 7)
    return rows


def _fields_by_day(ps, rad) -> dict:
    out = {}
    for p in ps:
        if p["kind"] == "field" and _live(p):
            names = out.setdefault(ymd(p["t"]), [])
            n = place_of(p, rad)
            if n not in names:
                names.append(n)
    return out


def report(ctx, user, scope: str) -> dict:
    if scope not in SCOPES:
        raise bad_request("조회 범위는 today · week · month 중 하나입니다.")
    cfg = load_cfg(ctx.repo)
    rad = radius_of(cfg, user["hr"])
    today, now = ctx.clock.today(), ctx.clock.now()
    ps = att.user_punches(ctx, user["id"])
    fields = _fields_by_day(ps, rad)
    op = pr.open_of(ps, now)
    live = elapsed_today(ps, today, now) if op is not None else None    # 근무 중인 오늘: 실제로 흐른 시간

    def rows_of(start, end):
        rs = _week_rows(ctx, cfg, user, start, end)
        for r in rs:
            if r["day"] == today and live is not None:
                r["net"] = live
        return rs

    if scope == "today":
        row = rows_of(today, today)[0]
        mine = [p for p in ps if ymd(p["t"]) == today and _live(p)]
        return {"scope": "today", "date": today, "dow": DOW[dow_of(today)], "now": now.strftime("%H:%M"),
                "open": op is not None, "worked": row["net"], "leave": row["leave"], "leave_half": row["leave_half"],
                "entries": [{"t": p["t"].astimezone(KST).strftime("%H:%M"), "kind": p["kind"], "kind_name": pr.KIND_NAME[p["kind"]],
                             "place": place_of(p, rad), "status": p["status"],
                             "lat": (p.get("pos") or {}).get("lat"), "lng": (p.get("pos") or {}).get("lng")} for p in mine]}

    if scope == "week":
        mon = monday_of(today)
        rows = rows_of(mon, today)
        days = [{"day": r["day"], "dow": DOW[dow_of(r["day"])], "t_in": _hm(r["t_in"]), "t_out": _hm(r["t_out"]),
                 "net": r["net"], "open": r["open"], "fields": fields.get(r["day"], []), "leave": r["leave"],
                 "leave_half": r["leave_half"], "hol": r["hol"]} for r in rows]
        return {"scope": "week", "mon": mon, "sun": add_days(mon, 6), "today": today,
                "worked": sum(d["net"] for d in days), "sched": att.calc_week(ctx, cfg, user, mon)["sched"], "days": days}

    first = today[:8] + "01"
    last_day = calendar.monthrange(int(today[:4]), int(today[5:7]))[1]
    rows = {r["day"]: r for r in rows_of(first, today)}
    parts = []
    for a, b in ((1, 10), (11, 20), (21, last_day)):
        s, e = f"{today[:8]}{a:02d}", f"{today[:8]}{b:02d}"
        rs = [r for d, r in rows.items() if s <= d <= e]
        names = []
        for r in rs:
            for n in fields.get(r["day"], []):
                if n not in names:
                    names.append(n)
        parts.append({"from": a, "to": b, "last": b == last_day, "future": s > today, "worked": sum(r["net"] for r in rs),
                      "days": sum(1 for r in rs if r["net"] > 0), "leave_days": sum(1 for r in rs if r["leave"]), "fields": names})
    return {"scope": "month", "month": today[:7], "today": today, "worked": sum(p["worked"] for p in parts), "parts": parts}
