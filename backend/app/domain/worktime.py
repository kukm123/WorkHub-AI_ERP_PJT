"""휴게 구간 차감, 일 근무 분할, 외근 인정, 지각·조퇴.
- 일반·시차: 출근~퇴근에서 휴게를 자동 차감. 지각·조퇴는 이 두 제도에만 있다(오전/오후반차는 기준 시각을 옮김).
- 외근직: 출퇴근 시각이 없다. 설정한 인정 시간대 안에 GPS 기록이 1건이라도 있으면 1일 근로시간(주간 근무시간 ÷ 5) 전체를 인정.
- 일반·시차·자율은 외근 기록이 있는 날도 출근~퇴근 실제 시간(휴게 차감)으로 센다. 외근 기록은 장소 표시일 뿐(v4.95, 예전엔 1일 근로시간 자동 인정).
- 외근직 예외: 휴일은 승인된 연장근무 신청분만, 연차일은 0, 반차일은 남은 시간만(field_segments).
- 자율: 시간·위치 자유(실제 기록된 구간만 합산, 휴게는 시간만 차감·시작 시각 없음).
- 휴게: 일반·시차는 시작 시각+시간, 외근·자율은 30·60·90·120분 중 택1(시작 시각 없는 자율 휴게). 자율은 출근한 날마다 (퇴근 − 출근 − 휴게)를 근무로 보고, 주간 합계를 주간 근무시간과 비교한다.
출처: cutBreak/dayInfo 1096~1120행
구현 시점: Phase 2
"""
import math

from app.domain.dates import at_t, dow_of, tmin, ymd
from app.domain.punch_rules import counted
from app.domain.regime import regime_of, weekly_target


def cut_break(segs: list, rg: dict, force: bool) -> list:
    b0 = tmin(rg["brkAt"])
    b1 = b0 + rg["brk"]
    cut, out = 0, []
    gross = sum(b - a for a, b in segs)
    for a, b in segs:
        x, y = max(a, b0), min(b, b1)
        if y > x:
            cut += y - x
            if x > a:
                out.append([a, x])
            if y < b:
                out.append([y, b])
        else:
            out.append([a, b])
    rest = rg["brk"] - cut
    if rest > 0 and (force or gross >= 240) and out:
        last = out[-1]
        if last[1] - last[0] > rest:
            last[1] -= rest
    return out


def cut_break_untimed(segs: list, brk: int, force: bool) -> list:
    """휴게 시작 시각이 없는 휴게(자율 휴게): 하루 근무에서 휴게 분만큼 뒤쪽부터 뺀다.
    force=True(자율 근무)면 출근한 날마다 항상 빼고(퇴근 − 출근 − 휴게, 0 미만은 0), False 면 하루 합계 4시간 이상일 때만."""
    out = [list(s) for s in segs]
    if brk <= 0 or not out or not (force or sum(b - a for a, b in out) >= 240):
        return out
    left = brk
    for s in reversed(out):
        k = min(left, s[1] - s[0])
        s[1] -= k
        left -= k
        if left <= 0:
            break
    return [s for s in out if s[1] > s[0]]


def daily_minutes(rg: dict, cfg=None) -> int:
    """1일 근로시간(분) = 주간 근무시간 ÷ 5일."""
    target = weekly_target(cfg, rg) if cfg else float(rg.get("target") or 40)
    return int(round(target * 60 / 5))


def merge_segs(segs: list) -> list:
    """겹치는 구간을 합친다(같은 시간을 두 번 세지 않게)."""
    out = []
    for a, b in sorted(s for s in segs if s[1] > s[0]):
        if out and a <= out[-1][1]:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def _minus(segs: list, cut: list) -> list:
    """segs 에서 cut 과 겹치는 부분을 뺀다."""
    out = []
    for a, b in segs:
        parts = [[a, b]]
        for c, d in cut:
            nxt = []
            for x, y in parts:
                if d <= x or c >= y:
                    nxt.append([x, y])
                    continue
                if x < c:
                    nxt.append([x, c])
                if d < y:
                    nxt.append([d, y])
            parts = nxt
        out += parts
    return merge_segs(out)


UNIT = 15                                  # 15분 단위 절삭


def field_segments(cfg, rg, day: str, lv: dict, otreqs: list, w0: int, w1: int, gps: list, recognized=None):
    """외근일의 인정 구간 → (기본 구간, 추가 구간). 추가 구간은 주 기준과 무관하게 초과(보상휴가·수당)로 적립된다.
    - 기본: 인정 시간대 안(또는 앞)에 GPS 가 1건이라도 있으면 기준 직군(일반 근무)의 1일 근무시간 인정.
            반차·보상휴가 시간은 뺀다(오전 휴가 → 뒤쪽, 오후 휴가 → 앞쪽). 종일 휴가(연차)면 0.
    - 앞: 인정 시작 전 GPS 가 있으면 (인정 시작 - 첫 GPS) 를 15분 단위로 절삭해 추가.
    - 뒤: 인정 끝 이후 GPS 가 있고 인정 시간대 안에도 GPS 가 있으면 (마지막 GPS - 인정 끝) 을 15분 단위로 절삭해 추가.
    - 신청 필수 시간대(기본 20:00~06:00)와 휴일(휴일근로 요일·공휴일)은 승인된 연장근무 신청분만 인정.
    - 승인된 연장근무 신청 시간도 추가 구간. 겹치는 시간은 한 번만 센다."""
    ot = cfg.get("ot") or {}
    req = ot.get("reqBand") or {"from": "20:00", "to": "06:00"}
    open0, open1 = tmin(req["to"]), tmin(req["from"])          # 신청 없이 인정되는 시간: 06:00 ~ 20:00
    approved = merge_segs([[tmin(r["from"]), tmin(r["to"])] for r in otreqs if r["date"] == day and r["status"] == "승인"])
    if leave_frac(lv) >= 1 or (lv.get("am") and lv.get("pm")):
        return [], []
    if dow_of(day) in ot.get("holDays", []) or day in cfg.get("holidays", []):
        return [], approved
    inside = any(w0 <= m <= w1 for m in gps)
    before = [m for m in gps if m < w0]
    after = [m for m in gps if m > w1]
    if recognized is None:
        recognized = inside or bool(before)
    if not recognized:
        return [], []
    d = daily_minutes(rg, cfg)
    left = max(0, d - int(round(d * leave_frac(lv))))
    base = ([[w0 + d - left, w0 + d]] if lv.get("am") or lv.get("front") else [[w0, w0 + left]]) if left > 0 else []
    extra = []
    if before:
        s0 = max(min(before), open0)
        m = (w0 - s0) // UNIT * UNIT
        if m > 0:
            extra.append([w0 - m, w0])
    if after and inside:
        e1 = min(max(after), open1)
        m = (e1 - w1) // UNIT * UNIT
        if m > 0:
            extra.append([w1, w1 + m])
    return base, _minus(merge_segs(extra + approved), base)


def leave_frac(lv: dict) -> float:
    """그날 휴가 비중(0~1). frac 이 없으면(예전 형식) 8시간 기준."""
    if not lv:
        return 0.0
    if "frac" in lv:
        return min(1.0, float(lv["frac"]))
    return min(1.0, float(lv.get("hours", 0) or 0) / 8)


def norm_leaves(leaves) -> dict:
    """{일자: {hours, frac, am, pm, front, back}}. front·back = 시간 단위 보상휴가(분, 출근 늦춤·일찍 퇴근).
    일자 집합(예전 형식)이면 종일 휴가로 본다."""
    if not leaves:
        return {}
    if isinstance(leaves, dict):
        return leaves
    return {d: {"hours": 8, "frac": 1.0, "am": True, "pm": True} for d in leaves}


def _waiting_fix(punches: list, p: dict) -> bool:
    """이 출근에 관리자 확인 전의 퇴근 정정(fix_in)이 걸려 있는가."""
    return any(q.get("fix") and q["status"] == "확인대기" and q.get("fix_in") == p.get("id") for q in punches)


def day_info(cfg, hr, day: str, punches: list, otreqs: list, leaves=None) -> dict:
    """punches: 이 직원의 기록 전체(t=datetime). otreqs: 초과근무 신청. leaves: {일자: {hours, am, pm}}."""
    rg = regime_of(cfg, hr)
    lv = norm_leaves(leaves).get(day) or {}
    ps = sorted((p for p in punches if counted(p)), key=lambda p: p["t"])
    base = at_t(day, "00:00")
    m = lambda t: int(math.floor((t - base).total_seconds() / 60 + 0.5))
    w0, w1 = tmin(rg["start"]), tmin(rg["end"])
    raw, ins, is_open, has_field, in_window = [], [], False, False, False
    for i, p in enumerate(ps):
        if ymd(p["t"]) != day:
            continue
        mm = m(p["t"])
        if w0 <= mm <= w1:
            in_window = True
        if p["kind"] == "field":
            has_field = True
        if p["kind"] in ("in", "dirIn"):
            ins.append(mm)
            if _waiting_fix(punches, p):          # 퇴근 정정이 관리자 확인 대기: 확정될 때까지 이 출근은 계산하지 않는다(철야로도 묶지 않음)
                continue
            e = next((q for q in ps[i + 1:] if q["kind"] != "field"), None)     # 바로 다음 출퇴근 기록이 퇴근일 때만 짝(사이에 출근이 또 있으면 짝 없음)
            if e and e["kind"] in ("out", "dirOut"):
                raw.append([mm, m(e["t"])])
            elif e is None:
                is_open = True
    gps = [m(p["t"]) for p in ps if ymd(p["t"]) == day]
    before_win = rg["type"] == "field" and any(x < w0 for x in gps)
    # v4.95 1일 근로시간(주간 ÷ 5) 자동 인정은 외근직만. 일반·시차·자율은 외근 기록이 있어도 출근~퇴근 실제 시간(휴게 차감)으로 센다.
    daily = rg["type"] == "field" and (in_window or before_win)
    field = daily if rg["type"] == "field" else has_field          # 표시용(외근한 날) · 일반·시차 지각·조퇴 판정 제외
    xsegs = []
    if daily:
        segs, xsegs = field_segments(cfg, rg, day, lv, otreqs, w0, w1, gps)
    else:
        segs = cut_break([list(s) for s in raw], rg, False) if rg["type"] in ("fixed", "flex")             else cut_break_untimed(raw, int(rg.get("brk") or 0), rg["type"] == "free")
    late = early = 0
    if rg["type"] in ("fixed", "flex") and not field and 1 <= dow_of(day) <= 5 and day not in cfg["holidays"] \
            and not (lv.get("am") and lv.get("pm")) and leave_frac(lv) < 1:
        es, ee = w0, w1
        b0, b1 = tmin(rg["brkAt"]), tmin(rg["brkAt"]) + rg["brk"]
        if lv.get("am"):
            es = b1                                 # 오전반차: 점심 이후부터 근무
        elif lv.get("front"):                       # 시간 단위 보상휴가(출근 늦춤): 휴게를 건너뛰어 그만큼 뒤로
            es = w0 + int(lv["front"])
            if es > b0:
                es += rg["brk"]
        if lv.get("pm"):
            ee = b0                                 # 오후반차: 점심 전까지 근무
        elif lv.get("back"):                        # 시간 단위 보상휴가(일찍 퇴근)
            ee = w1 - int(lv["back"])
            if ee < b1:
                ee -= rg["brk"]
        if ins:
            late = max(0, min(ins) - es)
        if raw and not is_open:
            early = max(0, ee - max(b for _, b in raw))
    # 화면 표시용 출근·퇴근 시각(그날 0시 기준 분, 자정을 넘긴 퇴근은 1440 이상). 기록이 없으면 GPS 구간 양 끝
    t_in = min(ins) if ins else None
    t_out = max(b for _, b in raw) if raw else None
    allseg = segs + xsegs
    if t_in is None and allseg:
        t_in = min(a for a, _ in allseg)
    if t_out is None and allseg and not is_open:
        t_out = max(b for _, b in allseg)
    day_ins = {p.get("id") for p in ps if ymd(p["t"]) == day and p["kind"] in ("in", "dirIn")}
    fixw = any(q.get("fix_in") in day_ins for q in punches if q.get("fix") and q["status"] == "확인대기")   # 이 날 출근의 퇴근 정정이 관리자 확인 대기
    return {"day": day, "fix_wait": fixw, "segs": segs, "xsegs": xsegs, "net": sum(b - a for a, b in segs + xsegs), "field": field, "open": is_open,
            "late": late, "early": early, "t_in": t_in, "t_out": t_out}
