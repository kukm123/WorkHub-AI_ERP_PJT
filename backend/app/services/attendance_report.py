"""my AI 근무 기록 카드(v4.91): 오늘 · 이번 주 · 이번 달 근무를 시계열로 묶어 돌려준다(본인 것만).
- 오늘: 그날 기록(시각·종류·장소)과 지금까지 근무시간. 출근 중이면 마지막 출근부터 지금까지를 더한다.
- 이번 주: 월~오늘 하루별 출근~퇴근 시각·근무시간·외근지·휴가.
- 이번 달: 1~10일 · 11~20일 · 21일~말일 구간별 근무시간·근무일·외근지·휴가일(오늘까지).
근무시간은 주간 계산(weekcalc: 휴게 제외·외근 구간 포함)과 같은 값을 쓴다. 단 아직 근무 중인 오늘은 실제로 흐른 시간(v4.92:
외근일이면 주간 계산이 근로제도 근무 구간을 통째로 넣어 1시간 일해도 8시간으로 보였다).
장소 이름은 거래처 → 사업장 반경 안이면 사업장(짧게: '사업장_본사' → '본사') → 그 밖은 '미등록지'. 오늘 기록에는 좌표도 준다(눌러서 지도).
v4.94: 지난주 · N월 N째/마지막 주 · 지난달 · N월도 조회(off · month · nth), 소정 미달 주(short: 주별 실근무/소정, 소정은 휴일·휴가 뺀 값).
처음 기록한 날(first) 이전 주는 '앱 사용 전(before)', 사용 중인데 기록이 없는 주는 '기록 없음(none)'으로 미달 판정에서 뺀다.
구현 시점: v4.91 · v4.94
"""
import calendar
from datetime import date, datetime

from app.domain import punch_rules as pr
from app.domain.dates import KST, add_days, dow_of, monday_of, ymd
from app.domain.regime import radius_of
from app.errors import bad_request
from app.services import attendance_service as att
from app.services.settings_service import load_cfg

DOW = "일월화수목금토"
SCOPES = ("today", "week", "month", "short")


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


def today_live(ctx, user, ps: list | None = None):
    """근무 중이면 오늘 실제로 흐른 근무 분, 아니면 None (카드·AI 답이 같은 값을 쓰게, v4.94)."""
    ps = att.user_punches(ctx, user["id"]) if ps is None else ps
    now = ctx.clock.now()
    return elapsed_today(ps, ctx.clock.today(), now) if pr.open_of(ps, now) is not None else None


def first_day(ps: list):
    """처음 남긴 근태 기록 날짜(그 이전은 앱 사용 전). 없으면 None."""
    ds = [ymd(p["t"]) for p in ps if _live(p)]
    return min(ds) if ds else None


def _year_of(month: int, today: str) -> int:
    """'10월'처럼 연도 없이 말한 달: 아직 오지 않은 달이면 작년."""
    y = int(today[:4])
    return y - 1 if month > int(today[5:7]) else y


def _resolve_week(today: str, off: int, month, nth) -> str:
    if month:
        y = _year_of(month, today)
        last = calendar.monthrange(y, month)[1]
        day = last if nth == "last" else min(last, 1 + 7 * (max(1, int(nth or 1)) - 1))
        return monday_of(f"{y}-{month:02d}-{day:02d}")
    return add_days(monday_of(today), 7 * off)


def _resolve_month(today: str, off: int, month) -> str:
    if month:
        return f"{_year_of(month, today)}-{month:02d}"
    y, m = int(today[:4]), int(today[5:7]) + off
    while m < 1:
        y, m = y - 1, m + 12
    while m > 12:
        y, m = y + 1, m - 12
    return f"{y}-{m:02d}"


def _int(v, lo, hi, name):
    if v in (None, ""):
        return None
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise bad_request(f"{name} 값이 올바르지 않습니다.")
    if not lo <= n <= hi:
        raise bad_request(f"{name} 값이 올바르지 않습니다.")
    return n


MAX_SHORT_WEEKS = 26


def _weeks_between(this_mon: str, mon: str) -> int:
    """이번 주 기준 몇 주 전인지(0 이번 주, -1 지난주 …)."""
    d = date.fromisoformat(mon) - date.fromisoformat(this_mon)
    return d.days // 7


def report(ctx, user, scope: str, off=0, month=None, nth=None, weeks=None, since=None) -> dict:
    """scope: today | week(off=-1 지난주, month+nth=N째·last 마지막 주) | month(off=-1 지난달, month=N월)
    | short(소정 미달 주: since=N월부터 또는 최근 weeks 주, 기본 8주)"""
    if scope not in SCOPES:
        raise bad_request("조회 범위는 today · week · month · short 중 하나입니다.")
    off = _int(off, -60, 0, "off") or 0
    month = _int(month, 1, 12, "month")
    since = _int(since, 1, 12, "since")
    weeks = _int(weeks, 1, MAX_SHORT_WEEKS, "weeks")
    if nth not in (None, "", "last"):
        nth = _int(nth, 1, 5, "nth")
    cfg = load_cfg(ctx.repo)
    rad = radius_of(cfg, user["hr"])
    today, now = ctx.clock.today(), ctx.clock.now()
    ps = att.user_punches(ctx, user["id"])
    fields = _fields_by_day(ps, rad)
    op = pr.open_of(ps, now)
    live = elapsed_today(ps, today, now) if op is not None else None    # 근무 중인 오늘: 실제로 흐른 시간
    first = first_day(ps)
    this_mon = monday_of(today)

    def rows_of(start, end):
        rs = _week_rows(ctx, cfg, user, start, end)
        for r in rs:
            if r["day"] == today and live is not None:
                r["net"] = live
        return rs

    if scope == "short":
        start = monday_of(f"{_year_of(since, today)}-{since:02d}-01") if since else add_days(this_mon, -7 * ((weeks or 8) - 1))
        if add_days(start, 7 * MAX_SHORT_WEEKS) <= this_mon:
            start = add_days(this_mon, -7 * (MAX_SHORT_WEEKS - 1))
        out, mon = [], start
        while mon <= this_mon:
            sun = add_days(mon, 6)
            rs = rows_of(mon, min(sun, today))
            sched = att.calc_week(ctx, cfg, user, mon)["sched"]
            worked = sum(r["net"] for r in rs)
            has = any(mon <= ymd(p["t"]) <= sun and _live(p) for p in ps)
            if mon == this_mon:
                st = "current"
            elif first is None or sun < first:
                st = "before"                                  # 앱 사용 전: 미달로 보지 않는다
            elif not has and worked == 0 and sched > 0:
                st = "none"                                    # 사용 중인데 그 주 기록이 하나도 없음
            else:
                st = "short" if worked < sched else "ok"
            out.append({"mon": mon, "sun": sun, "worked": worked, "sched": sched, "status": st})
            mon = add_days(mon, 7)
        return {"scope": "short", "today": today, "from": start, "first": first, "since": since,
                "weeks": out, "short": sum(1 for w in out if w["status"] == "short")}

    if scope == "today":
        row = rows_of(today, today)[0]
        mine = [p for p in ps if ymd(p["t"]) == today and _live(p)]
        return {"scope": "today", "date": today, "dow": DOW[dow_of(today)], "now": now.strftime("%H:%M"),
                "open": op is not None, "worked": row["net"], "leave": row["leave"], "leave_half": row["leave_half"],
                "entries": [{"t": p["t"].astimezone(KST).strftime("%H:%M"), "kind": p["kind"], "kind_name": pr.KIND_NAME[p["kind"]],
                             "place": place_of(p, rad), "status": p["status"],
                             "lat": (p.get("pos") or {}).get("lat"), "lng": (p.get("pos") or {}).get("lng")} for p in mine]}

    if scope == "week":
        mon = _resolve_week(today, off, month, nth)
        if mon > this_mon:
            raise bad_request("아직 오지 않은 주입니다.")
        sun = add_days(mon, 6)
        rows = rows_of(mon, min(sun, today))
        past = mon < this_mon
        days = [{"day": r["day"], "dow": DOW[dow_of(r["day"])], "t_in": _hm(r["t_in"]), "t_out": _hm(r["t_out"]),
                 "net": r["net"], "open": r["open"], "fields": fields.get(r["day"], []), "leave": r["leave"],
                 "leave_half": r["leave_half"], "hol": r["hol"],
                 **({"empty": True} if past and not r["net"] and not r["t_in"] and not r["leave"] else {})} for r in rows]   # v5.3 지난 주도 월~일 모두(빈 날은 기록 없음)
        return {"scope": "week", "mon": mon, "sun": sun, "today": today, "rel": _weeks_between(this_mon, mon), "first": first, "before": first is None or sun < first,
                "worked": sum(d["net"] for d in days), "sched": att.calc_week(ctx, cfg, user, mon)["sched"], "days": days}

    ym = _resolve_month(today, off, month)
    if ym > today[:7]:
        raise bad_request("아직 오지 않은 달입니다.")
    last_day = calendar.monthrange(int(ym[:4]), int(ym[5:7]))[1]
    end = min(f"{ym}-{last_day:02d}", today)
    rows = {r["day"]: r for r in rows_of(f"{ym}-01", end)}
    parts = []
    for a, b in ((1, 10), (11, 20), (21, last_day)):
        s, e = f"{ym}-{a:02d}", f"{ym}-{b:02d}"
        rs = [r for d, r in rows.items() if s <= d <= e]
        names = []
        for r in rs:
            for n in fields.get(r["day"], []):
                if n not in names:
                    names.append(n)
        parts.append({"from": a, "to": b, "last": b == last_day, "future": s > today, "worked": sum(r["net"] for r in rs),
                      "days": sum(1 for r in rs if r["net"] > 0), "leave_days": sum(1 for r in rs if r["leave"]), "fields": names,
                      "before": first is None or e < first})
    return {"scope": "month", "month": ym, "today": today, "this": ym == today[:7], "end": end, "first": first,
            "before": first is None or end < first, "worked": sum(p["worked"] for p in parts), "parts": parts}
