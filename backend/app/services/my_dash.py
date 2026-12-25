"""my AI 맞춤 대시보드: 말로 요청하면 본인 기준 데이터(근태·휴가·연장·일정·투두·PJT·경비)를 모아 모달로 보여 준다.
- AI 는 '무엇을·어느 기간·어떤 모양으로'(spec)만 고른다. 숫자는 모두 서버가 계산한다. AI 를 못 쓰면 규칙(rule_spec)으로 고른다.
- v5.1 요청마다 형태가 바뀐다: 블록별 표현(views: 막대·선·도넛·표·숫자·목록), 크기, 배치(layout), 강조색(accent),
  이전 기간 비교(compare), 분석 관점(focus). 모두 정해진 값 안에서만 고르고, 화면은 그 값으로 조립한다.
- 대상은 항상 로그인한 본인이다. spec 에 사람을 넣는 자리가 없다. PJT 는 본인이 투입된 것만, 인건비·단가 금액은 내지 않는다.
- 해설(insight)만 집계 숫자를 AI 로 보낸다. 'my AI 서버 조회 허용'을 켠 사람만, 일정·투두 제목은 빼고 보낸다.
  해설에 서버가 주지 않은 숫자가 있으면 그 줄은 버린다.
"""
import json
import re

from app.agent import hub, prompts, usage
from app.agent.client import AIError
from app.domain.dates import add_days, is_date, monday_of
from app.services import attendance_report as AR
from app.services import attendance_service as att
from app.services import briefing
from app.services import expense_service as EX
from app.services import leave_ot_service as lv
from app.services import my_items as MI
from app.services.settings_service import load_cfg

TOPICS = {"attendance": "근태", "leave": "휴가", "ot": "연장", "schedule": "일정", "todo": "투두", "pjt": "PJT", "expense": "경비"}
PERIODS = ("week", "last_week", "next_week", "month", "last_month", "quarter", "custom")
MAX_DAYS = 100
DAILY_MAX = 14          # 이 일수까지는 날짜별, 넘으면 주별 막대

# 주제별로 고를 수 있는 표현(첫 값이 기본). bar 막대 · line 추이 선 · donut 구성비 · table 표 · kpi 큰 숫자 · list 목록 · summary 요약+목록 · cards 카드
VIEWS = {"attendance": ["bar", "line", "table", "kpi"], "leave": ["summary", "list", "table", "kpi"], "ot": ["summary", "bar", "list", "table", "kpi"],
         "schedule": ["bar", "donut", "list", "table", "kpi"], "todo": ["summary", "donut", "list", "table", "kpi"],
         "pjt": ["cards", "bar", "table", "kpi"], "expense": ["bar", "donut", "table", "kpi"]}
SIZES = ("s", "m", "l")
LAYOUTS = ("grid", "focus", "report", "compact")      # 바둑판 · 첫 블록 크게 · 보고서(한 줄씩) · 숫자 위주
ACCENTS = ("green", "blue", "violet", "orange")
NOW_TOPICS = ("todo", "pjt")                           # 기간과 무관하게 지금 기준(이전 기간 비교 없음)

TOOL = {
    "name": "make_dashboard",
    "description": "사용자 본인의 업무 데이터 대시보드를 요청에 맞게 설계한다: 넣을 주제·기간과 함께 블록마다 표현·크기, 배치, 강조색, 이전 기간 비교, 분석 관점을 고른다. "
                   "숫자는 서버가 계산하므로 넣지 않는다. 늘 같은 틀로 만들지 말고 요청의 목적(추이·구성비·비교·한눈에 요약·보고서)에 맞는 모양을 고를 것.",
    "input_schema": {
        "type": "object",
        "properties": {
            "title": {"type": "string", "description": "대시보드 제목(20자 안팎, 숫자·사람 이름 없이). 예: 이번 달 근태와 PJT 현황"},
            "topics": {"type": "array", "items": {"type": "string", "enum": list(TOPICS)},
                       "description": "attendance 근태·근무시간, leave 휴가, ot 연장근무, schedule 일정, todo 투두, pjt 프로젝트, expense 경비. 요청에서 중요한 순서. 특정하지 않았으면 전부"},
            "period": {"type": "string", "enum": list(PERIODS), "description": "말하지 않았으면 month. quarter 는 최근 3개월"},
            "from": {"type": "string", "description": "period 가 custom 일 때 시작일 YYYY-MM-DD"},
            "to": {"type": "string", "description": "period 가 custom 일 때 끝일 YYYY-MM-DD"},
            "blocks": {"type": "array", "description": "보여 줄 순서대로 블록 설계(topics 와 같은 주제). 생략하면 기본 모양",
                       "items": {"type": "object", "properties": {
                           "topic": {"type": "string", "enum": list(TOPICS)},
                           "view": {"type": "string", "enum": sorted({v for vs in VIEWS.values() for v in vs}),
                                    "description": "attendance: bar·line(추이)·table·kpi / leave: summary·list·table·kpi / ot: summary·bar(날짜별)·list·table·kpi / "
                                                   "schedule: bar(종류별)·donut(구성비)·list(다가오는 일정)·table·kpi / todo: summary·donut(상태 비율)·list·table·kpi / "
                                                   "pjt: cards·bar(예산 소진율)·table·kpi / expense: bar(항목별)·donut(구성비)·table·kpi"},
                           "size": {"type": "string", "enum": list(SIZES), "description": "s 작게 · m 보통 · l 한 줄 전체(가장 중요한 것)"}},
                           "required": ["topic"]}},
            "layout": {"type": "string", "enum": list(LAYOUTS), "description": "grid 바둑판(기본) · focus 첫 블록을 크게 · report 보고서처럼 한 줄씩 · compact 숫자 위주로 짧게"},
            "accent": {"type": "string", "enum": list(ACCENTS), "description": "그래프 강조색. 말하지 않았으면 green"},
            "compare": {"type": "boolean", "description": "지난 기간과 비교(증감)를 원하면 true"},
            "focus": {"type": "string", "description": "AI 해설이 볼 분석 관점(40자 안팎, 사람 이름 없이). 예: 지각과 초과근무 패턴, 예산 소진 위험"},
        },
        "required": ["topics", "period"],
    },
}

RULES = [("attendance", r"근태|출퇴근|근무|근로|지각"), ("leave", r"근태|휴가|연차|반차"), ("ot", r"근태|연장|초과|야근"), ("schedule", r"일정|캘린더|미팅|회의"),
         ("todo", r"투두|할\s*일"), ("pjt", r"PJT|프로젝트|발주|예산"), ("expense", r"경비|지출|영수증")]
WHEN = [("last_week", r"지난\s*주|저번\s*주"), ("next_week", r"다음\s*주"), ("week", r"이번\s*주|금주|주간"), ("last_month", r"지난\s*달|저번\s*달|전월"),
        ("quarter", r"분기|(최근|지난)\s*(3|세)\s*(개월|달)"), ("month", r"이번\s*달|이달|금월|월간")]


def _month_end(first: str) -> str:
    return add_days(add_days(first, 31)[:8] + "01", -1)


def period_range(period: str, today: str) -> tuple:
    first, mon = today[:8] + "01", monday_of(today)
    if period == "week":
        return mon, add_days(mon, 6)
    if period == "last_week":
        return add_days(mon, -7), add_days(mon, -1)
    if period == "next_week":
        return add_days(mon, 7), add_days(mon, 13)
    if period == "last_month":
        return add_days(first, -1)[:8] + "01", add_days(first, -1)
    if period == "quarter":
        a = add_days(add_days(first, -1)[:8] + "01", -1)[:8] + "01"
        return a, _month_end(first)
    return first, _month_end(first)


def clean_spec(raw, today: str) -> dict:
    """AI·화면이 보낸 spec 을 허용된 값으로만 다시 만든다. 이상한 값은 기본값(이번 달·전체)."""
    raw = raw if isinstance(raw, dict) else {}
    want = raw.get("topics") if isinstance(raw.get("topics"), list) else []
    topics = [t for i, t in enumerate(want) if isinstance(t, str) and t in TOPICS and t not in want[:i]] or list(TOPICS)
    period = raw.get("period") if raw.get("period") in PERIODS else "month"
    a, b = str(raw.get("from") or ""), str(raw.get("to") or "")
    if period == "custom" and not (is_date(a) and is_date(b) and a <= b <= add_days(a, MAX_DAYS - 1)):
        period = "month"
    if period != "custom":
        a, b = period_range(period, today)
    title = re.sub(r"\s+", " ", str(raw.get("title") or "")).strip()[:40]
    blocks = clean_blocks(raw.get("blocks"), topics if isinstance(raw.get("topics"), list) and want else None)
    topics = [x["topic"] for x in blocks]
    layout = raw.get("layout") if raw.get("layout") in LAYOUTS else "grid"
    accent = raw.get("accent") if raw.get("accent") in ACCENTS else "green"
    focus = re.sub(r"\s+", " ", str(raw.get("focus") or "")).strip()[:60]
    return {"title": title or default_title(topics, period), "topics": topics, "period": period, "from": a, "to": b,
            "blocks": blocks, "layout": layout, "accent": accent, "compare": bool(raw.get("compare")), "focus": focus}


def clean_blocks(raw, topics) -> list:
    """블록 설계를 허용된 값으로. 주제 순서는 blocks → topics 순, 빠진 topics 는 뒤에 기본 모양으로 붙인다."""
    out, seen = [], set()
    for x in raw if isinstance(raw, list) else []:
        t = x.get("topic") if isinstance(x, dict) else None
        if t in TOPICS and t not in seen:
            seen.add(t)
            out.append({"topic": t, "view": x.get("view") if x.get("view") in VIEWS[t] else VIEWS[t][0],
                        "size": x.get("size") if x.get("size") in SIZES else "m"})
    for t in (topics if topics is not None else ([] if out else list(TOPICS))):
        if t not in seen:
            seen.add(t)
            out.append({"topic": t, "view": VIEWS[t][0], "size": "m"})
    return out[:len(TOPICS)]


def default_title(topics, period) -> str:
    when = {"week": "이번 주", "last_week": "지난주", "next_week": "다음 주", "month": "이번 달", "last_month": "지난달", "quarter": "최근 3개월"}.get(period, "선택 기간")
    return f"{when} {'업무' if len(topics) > 3 else '·'.join(TOPICS[t] for t in topics)} 현황"


# v5.1 모양 말: 문장에 분명히 적힌 것은 AI 가 다르게 골라도 따른다(AI 가 없을 때도 요청에 따라 모양이 바뀐다).
SHAPE = {"line": r"추이|흐름|트렌드|트랜드|변화|선\s*그래프|꺾은선", "donut": r"비율|비중|구성비?|도넛|파이|원\s*그래프|차지",
         "table": r"표로|표\s*형태|테이블|엑셀처럼", "kpi": r"숫자만|숫자로만"}
LAYOUT_WORDS = [("compact", r"한눈에|간단히|짧게|요약만|숫자만|숫자로만"), ("report", r"리포트|보고서|자세히|상세히"), ("focus", r"중점|위주로|집중|강조")]
ACCENT_WORDS = [("blue", r"파란|파랑|푸른|블루"), ("violet", r"보라|퍼플"), ("orange", r"주황|오렌지"), ("green", r"초록|녹색|그린")]
COMPARE = r"비교|대비|증감|늘었|줄었|보다\s*(많|적|늘|줄)|전\s*(주|월)\s*대비"


def rule_spec(text: str) -> dict:
    """문장에 분명히 적힌 주제·기간·모양(없으면 키가 없다)."""
    out = {}
    topics = [k for k, rx in RULES if re.search(rx, text, re.I)]
    base = text
    if re.search(COMPARE, text):                      # "지난달과 비교"의 지난달은 비교 기준이지 볼 기간이 아니다
        base = re.sub(r"(지난|저번|전)\s*(달|월|주)\s*(과|와|보다|대비|이랑|하고|랑)", " ", text)
    period = next((k for k, rx in WHEN if re.search(rx, base)), None)
    if period is None and base != text:
        period = "week" if re.search(r"(지난|저번|전)\s*주", text) else "month"
    if topics:
        out["topics"] = topics
    if period:
        out["period"] = period
    shape = next((v for v, rx in SHAPE.items() if re.search(rx, text)), None)
    if shape:
        out["shape"] = shape
    if lay := next((k for k, rx in LAYOUT_WORDS if re.search(rx, text)), None):
        out["layout"] = lay
    if acc := next((k for k, rx in ACCENT_WORDS if re.search(rx, text)), None):
        out["accent"] = acc
    if re.search(COMPARE, text):
        out["compare"] = True
    return out


def _shape_blocks(topics, blocks, shape) -> list:
    """문장의 모양 말(추이·비율·표·숫자만)을 그 모양을 그릴 수 있는 블록에 입힌다."""
    by = {b["topic"]: dict(b) for b in blocks or [] if isinstance(b, dict) and b.get("topic") in TOPICS}
    out = []
    for t in topics:
        b = by.get(t) or {"topic": t}
        if shape in VIEWS[t]:
            b["view"] = shape
        out.append(b)
    return out


def choose(text: str, picked, today: str) -> dict:
    """AI 가 고른 것 + 문장에 분명히 적힌 것. 적힌 기간은 그대로 따르고, 적힌 주제는 빠지지 않게 한다."""
    rule, picked = rule_spec(text), dict(picked) if isinstance(picked, dict) else {}
    if picked and isinstance(picked.get("topics"), list):
        picked["topics"] = picked["topics"] + [t for t in rule.get("topics", []) if t not in picked["topics"]]
    elif rule.get("topics"):
        picked["topics"] = rule["topics"]
    if rule.get("period") and picked.get("period") != rule["period"]:
        picked["period"] = rule["period"]
        picked.pop("title", None)               # 제목에 다른 기간이 적혔을 수 있다
    for k in ("layout", "accent", "compare"):
        if k in rule:
            picked[k] = rule[k]
    if rule.get("shape"):
        picked["blocks"] = _shape_blocks(picked.get("topics") or list(TOPICS), picked.get("blocks"), rule["shape"])
    if picked.get("layout") == "focus" and isinstance(picked.get("blocks"), list) and picked["blocks"]:
        picked["blocks"] = [{**picked["blocks"][0], "size": "l"}] + picked["blocks"][1:]
    return clean_spec(picked, today)


# ---------- 데이터 ----------
def _h(m) -> float:
    return round(m / 60, 1)


def _attendance(ctx, user, a, b, today):
    cfg, ps = load_cfg(ctx.repo), att.user_punches(ctx, user["id"])
    first, live = AR.first_day(ps), AR.today_live(ctx, user, ps)
    daily = add_days(a, DAILY_MAX - 1) >= b
    bars, net, ot, late, days, mon = [], 0, 0, 0, 0, monday_of(a)
    while mon <= b and mon <= today:
        w = att.calc_week(ctx, cfg, user, mon)
        rows = [{**r, "net": live if live is not None and r["day"] == today else r["net"]} for r in w["rows"] if a <= r["day"] <= b and r["day"] <= today]
        if daily:
            bars += [{"d": r["day"], "v": _h(r["net"]), "ot": _h(r.get("ot") or 0)} for r in rows]
        elif rows and first and add_days(mon, 6) >= first:
            whole = mon >= a and add_days(mon, 6) <= b
            bars.append({"d": mon, "v": _h(sum(r["net"] for r in rows)), "ot": _h(sum(r.get("ot") or 0 for r in rows)), "goal": _h(w["sched"]) if whole else None})
        net += sum(r["net"] for r in rows)
        ot += sum(r.get("ot") or 0 for r in rows)
        late += sum(1 for r in rows if r.get("late"))
        days += sum(1 for r in rows if r["net"] > 0)
        mon = add_days(mon, 7)
    return {"unit": "day" if daily else "week", "bars": bars, "hours": _h(net), "ot_hours": _h(ot), "late_days": late, "days": days}


def _leave(ctx, user, a, b, today):
    bal = lv.balance(ctx, user, today)
    rows = [l for l in lv.my_leaves(ctx, user["id"]) if a <= l["date"] <= b and l["status"] in ("대기", "승인")]
    return {"annual_left": bal["annual_left"], "comp_left": bal["comp_balance"],
            "approved": sum(1 for l in rows if l["status"] == "승인"), "waiting": sum(1 for l in rows if l["status"] == "대기"),
            "items": [{"d": l["date"], "type": l["type"], "label": l["label"], "status": l["status"]} for l in rows][:12]}


def _ot(ctx, user, a, b):
    mins = lambda r: int(r["to"][:2]) * 60 + int(r["to"][3:]) - int(r["from"][:2]) * 60 - int(r["from"][3:])
    rows = sorted((r for r in lv.my_ot(ctx, user["id"]) if a <= r["date"] <= b and r["status"] in ("대기", "승인")), key=lambda r: (r["date"], r["from"]))
    tot = lambda st: _h(sum(mins(r) for r in rows if r["status"] == st))
    return {"approved_hours": tot("승인"), "waiting_hours": tot("대기"), "count": len(rows),
            "items": [{"d": r["date"], "time": f"{r['from']}~{r['to']}", "reason": (r.get("reason") or "")[:60], "status": r["status"]} for r in rows][:12]}


def _schedule(ctx, user, a, b, today):
    rows = MI.events(ctx, user, user["id"], a, b)
    seen, kinds = set(), {}
    for e in rows:                                   # 여러 날 일정은 한 건으로 센다
        k = e.get("series") or e["id"]
        if k not in seen:
            seen.add(k)
            kinds[e.get("kind") or "기타"] = kinds.get(e.get("kind") or "기타", 0) + 1
    ahead = sorted((e for e in rows if e["date"] >= today), key=lambda e: (e["date"], e.get("time") or ""))
    return {"count": len(seen), "kinds": [{"k": k, "v": v} for k, v in sorted(kinds.items(), key=lambda x: (-x[1], x[0]))][:8],
            "next": [{"d": e["date"], "time": "종일" if e.get("allDay") else e.get("time") or "", "title": e.get("title") or ""} for e in ahead][:6]}


def _todo(ctx, user, today):
    rows = MI.todos(ctx, user)
    due = lambda t: str(t.get("due") or "")
    left = [t for t in rows if not t.get("done")]
    dated = lambda t: is_date(due(t))
    late = [t for t in left if dated(t) and due(t) < today]
    left.sort(key=lambda t: (0, due(t)) if dated(t) else (1, due(t)))
    return {"open": len(left), "done": len(rows) - len(left), "late": len(late), "today": sum(1 for t in left if due(t) == today),
            "items": [{"title": t.get("title") or "", "due": due(t), "late": dated(t) and due(t) < today, "from": t.get("from") or "", "to": t.get("toName") or ""} for t in left][:8]}


def _pjt(ctx, user, today):
    rows = briefing.pjt_rows(ctx, user, today, 12)
    return {"count": len(rows), "items": [{k: r[k] for k in ("id", "title", "role", "phase", "pct", "warn", "my_tasks", "late_tasks", "approvals")} for r in rows]}


def _expense(ctx, user, a, b):
    rows = EX.lookup_items(ctx, user, a, b)
    by = {}
    for x in rows:
        by[x["label"]] = by.get(x["label"], 0) + int(x["amount"] or 0)
    top = sorted(by.items(), key=lambda x: (-x[1], x[0]))
    out = [{"k": k, "v": v} for k, v in top[:6]]
    if len(top) > 6:
        out.append({"k": "그 외", "v": sum(v for _, v in top[6:])})
    return {"total": sum(by.values()), "count": len(rows), "by": out}


def prev_range(spec: dict) -> tuple:
    """비교할 바로 앞 기간: 달 단위는 앞 달(분기는 앞 3개월), 그 밖에는 같은 길이만큼 앞."""
    a, b, p = spec["from"], spec["to"], spec["period"]
    if p in ("month", "last_month"):
        pa = add_days(a, -1)[:8] + "01"
        return pa, add_days(a, -1)
    if p == "quarter":
        pa = add_days(add_days(add_days(a, -1)[:8] + "01", -1)[:8] + "01", -1)[:8] + "01"
        return pa, add_days(a, -1)
    n = 0
    while add_days(a, n) < b:
        n += 1
    return add_days(a, -(n + 1)), add_days(a, -1)


# 비교에 쓰는 숫자(이전 기간도 같은 함수로 계산)
PREV_KEYS = {"attendance": ("hours", "ot_hours", "days", "late_days"), "leave": ("approved", "waiting"),
             "ot": ("approved_hours", "waiting_hours", "count"), "schedule": ("count",), "expense": ("total", "count")}


PREV_KO = {"hours": "실근무_시간", "ot_hours": "초과_시간", "days": "출근일", "late_days": "지각일", "approved": "승인", "waiting": "승인대기",
           "approved_hours": "승인_시간", "waiting_hours": "대기_시간", "count": "건수", "total": "합계_원"}


def build(ctx, user, raw) -> dict:
    today = ctx.clock.today()
    spec = clean_spec(raw, today)
    data = _collect(ctx, user, spec["topics"], spec["from"], spec["to"], today)
    if spec["compare"]:
        pa, pb = prev_range(spec)
        old = _collect(ctx, user, [t for t in spec["topics"] if t in PREV_KEYS], pa, pb, today)
        for t, v in old.items():
            data[t]["prev"] = {"from": pa, "to": pb, **{k: v[k] for k in PREV_KEYS[t]}}
        if "attendance" in old:                       # 첫 근태 기록 전 기간은 0시간이 아니라 '기록 없음'(앱 사용 전)
            first = AR.first_day(att.user_punches(ctx, user["id"]))
            if not first or pb < first:
                data["attendance"]["prev"] = {"from": pa, "to": pb, "no_record": True}
    return {"spec": spec, "today": today, "at": ctx.clock.now().isoformat(timespec="seconds"), "can_insight": bool(user.get("ai_share")),
            "data": data}


def _collect(ctx, user, topics, a, b, today) -> dict:
    make = {"attendance": lambda: _attendance(ctx, user, a, b, today), "leave": lambda: _leave(ctx, user, a, b, today), "ot": lambda: _ot(ctx, user, a, b),
            "schedule": lambda: _schedule(ctx, user, a, b, today), "todo": lambda: _todo(ctx, user, today), "pjt": lambda: _pjt(ctx, user, today),
            "expense": lambda: _expense(ctx, user, a, b)}
    return {t: make[t]() for t in topics}


# ---------- 해설 ----------
def facts(d: dict) -> dict:
    """AI 로 보내는 값: 집계 숫자와 PJT 이름만. 일정·투두 제목, 연장 사유, 경비 가게 이름은 뺀다."""
    x, out = d["data"], {"기간": f"{d['spec']['from']}~{d['spec']['to']}", "오늘": d["today"]}
    if d["spec"].get("focus"):
        out["분석_관점"] = d["spec"]["focus"]
    prev = {t: v["prev"] for t, v in x.items() if isinstance(v, dict) and v.get("prev")}
    if prev:
        p = next(iter(prev.values()))
        out["이전기간"] = {"기간": f"{p['from']}~{p['to']}", **{TOPICS[t]: ("앱 사용 전이라 기록 없음(0시간 아님)" if pv.get("no_record") else {PREV_KO[k]: v for k, v in pv.items() if k in PREV_KO})
                                                         for t, pv in prev.items()}}
    if v := x.get("attendance"):
        out["근태"] = {"실근무_시간": v["hours"], "초과_시간": v["ot_hours"], "출근일": v["days"], "지각일": v["late_days"],
                     ("일별" if v["unit"] == "day" else "주별(시작일)"): [{"날짜": r["d"], "시간": r["v"], **({"소정": r["goal"]} if r.get("goal") else {})} for r in v["bars"]]}
    if v := x.get("leave"):
        out["휴가"] = {"연차_잔여일": v["annual_left"], "보상휴가_잔여시간": v["comp_left"], "승인": v["approved"], "승인대기": v["waiting"]}
    if v := x.get("ot"):
        out["연장신청"] = {"승인_시간": v["approved_hours"], "대기_시간": v["waiting_hours"], "건수": v["count"]}
    if v := x.get("schedule"):
        out["일정"] = {"건수": v["count"], "종류별": {r["k"]: r["v"] for r in v["kinds"]}, "남은_일정_날짜": [r["d"] for r in v["next"]]}
    if v := x.get("todo"):
        out["투두"] = {"남음": v["open"], "완료": v["done"], "기한지남": v["late"], "오늘마감": v["today"]}
    if v := x.get("pjt"):
        out["PJT"] = [{"이름": r["title"], "내역할": r["role"], "단계": r["phase"], "예산소진율_퍼센트": r["pct"], "내할일": r["my_tasks"], "지난할일": r["late_tasks"], "내승인대기": r["approvals"]} for r in v["items"]]
    if v := x.get("expense"):
        out["경비"] = {"합계_원": v["total"], "건수": v["count"]}
    return out


NUM = re.compile(r"\d+(?:\.\d+)?")


def _nums(s: str) -> set:
    return {float(n) for n in NUM.findall(re.sub(r"(?<=\d),(?=\d{3})", "", s))}


def keep_grounded(text: str, f: dict) -> list:
    """해설 줄 가운데 서버가 준 숫자만 쓴 줄(최대 4줄)."""
    ok, out = _nums(json.dumps(f, ensure_ascii=False)), []
    for ln in (text or "").splitlines():
        ln = re.sub(r"^\s*(?:[-*•·]|\d+[.)]\s)\s*", "", ln).replace("**", "").strip()
        if ln and _nums(ln) <= ok:
            out.append(ln[:200])
    return out[:4]


def insight(ctx, user, raw) -> dict:
    """대시보드 숫자를 말로 풀어 준다. 쓸 수 없으면 lines 는 비고 why 에 이유."""
    if not user.get("ai_share"):
        return {"lines": [], "why": "설정 › 내 계정 › 'my AI 서버 조회 허용'을 켜면 AI 해설을 볼 수 있습니다."}
    ai = hub.client(ctx, "analysis")
    if ai is None:
        return {"lines": [], "why": "사내 데이터 분석에 쓸 AI 연결이 없습니다. 소유자가 AI 연결에서 '사내 데이터 전송 허용'을 켜야 합니다."}
    if not usage.reserve(ctx, user["id"])[0]:
        return {"lines": [], "why": usage.limit_message(ctx, user["id"], "AI 해설은 내일 다시 볼 수 있습니다.")}
    f = facts(build(ctx, user, raw))
    try:
        r = ai.complete(prompts.DASH_INSIGHT, [{"role": "user", "content": json.dumps(f, ensure_ascii=False)}], None, 500)
    except AIError:
        return {"lines": [], "why": "AI 해설을 만들지 못했습니다. 잠시 후 다시 시도해 주세요."}
    u = r.get("usage") or {}
    usage.add_tokens(ctx, user["id"], "dashboard", int(u.get("input_tokens", 0) or 0), int(u.get("output_tokens", 0) or 0))
    lines = keep_grounded(r.get("text") or "", f)
    return {"lines": lines, "why": "" if lines else "AI 해설의 숫자를 확인할 수 없어 표시하지 않았습니다.",
            "by": f"{hub.notice_target(ai)}로 집계 숫자와 PJT 이름만 보냈습니다. 일정·투두 제목, 연장 사유, 경비 내용은 보내지 않았습니다."}


