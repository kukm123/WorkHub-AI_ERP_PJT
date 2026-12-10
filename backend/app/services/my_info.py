"""my AI 근태 질의응답(v4.76): AI 가 문맥을 판단해 lookup_my_info 도구로 '내 정보'를 조회하고, 그 결과로 답을 만든다.
- 본인 데이터만, 읽기 전용. 좌표·다른 사람 정보는 돌려주지 않는다.
- 서버에 있는 것: 출퇴근 기록(punches) · 주간 근무(week) · 휴가 잔여·신청(leave) · 연장 신청(ot).
- 이 기기(브라우저)에만 있는 것: 일정(schedule) · 투두(todo) · 경비(expense) — 화면이 질문과 함께 보낸 내 요약(local)에서 찾는다.
구현 시점: v4.76
"""
from app.domain.dates import add_days, dow_of, monday_of
from app.services import attendance_service as att
from app.services import leave_ot_service as lv

TOPICS = ("punches", "week", "leave", "ot", "schedule", "todo", "expense")
MAX_DAYS = 62
LEAVE_NAME = {"annual": "연차", "comp": "보상휴가"}
DOW = "일월화수목금토"
LOCAL_NOTE = "일정·투두·경비는 이 기기(브라우저)에만 저장되어 있어, 이 기기 화면에 있는 것만 볼 수 있습니다."


def _date(v, today):
    s = str(v or "").strip()
    if s in ("", "오늘"):
        return today
    if s == "내일":
        return add_days(today, 1)
    if s == "어제":
        return add_days(today, -1)
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        return s
    return None


def _range(inp, today):
    a, b = _date(inp.get("from"), today), _date(inp.get("to") or inp.get("from"), today)
    if not a or not b:
        return None, None, "날짜는 YYYY-MM-DD 로 주세요."
    if b < a:
        a, b = b, a
    if add_days(a, MAX_DAYS) < b:
        b = add_days(a, MAX_DAYS)
    return a, b, None


def _day(d):
    return f"{d}({DOW[dow_of(d)]})"


def _hm(m):
    m = int(m or 0)
    return f"{m // 60}시간 {m % 60}분" if m % 60 else f"{m // 60}시간"


def _punches(ctx, user, a, b):
    out = []
    for p in att.user_punches(ctx, user["id"]):
        x = att._pub(p)
        d = x["t"][:10]
        if a <= d <= b:
            place = "위치 없이 시간만" if x["time_only"] else (x.get("client") or x.get("site") or "")
            out.append({"date": _day(d), "time": x["t"][11:16], "kind": x["kind_name"], "place": place,
                        "status": x["status"], **({"auto": True} if x.get("auto") else {})})
    return {"records": out[-120:], "count": len(out)}


def _week(ctx, user, a, b):
    weeks, mon = [], monday_of(a)
    while mon <= b and len(weeks) < 6:
        w = att.week_view(ctx, user, mon)
        days = [{"day": _day(r["day"]), "in": r.get("t_in"), "out": r.get("t_out"), "work": _hm(r["net"]),
                 **({"ot": _hm(r["ot"])} if r.get("ot") else {}), **({"leave_hours": r["leave_hours"]} if r.get("leave") else {}),
                 **({"field": True} if r.get("field") else {}), **({"late_min": r["late"]} if r.get("late") else {}),
                 **({"early_min": r["early"]} if r.get("early") else {}), **({"holiday": True} if r.get("hol") else {})}
                for r in w["rows"] if a <= r["day"] <= b]
        weeks.append({"week": f"{mon}~{add_days(mon, 6)}", "worked": _hm(w["worked"]), "scheduled": _hm(w["sched"]),
                      "overtime": _hm(w["ot_min"]), "late_days": w["late_days"], "early_days": w["early_days"],
                      "closed": w.get("closed", False), "days": days})
        mon = add_days(mon, 7)
    return {"weeks": weeks}


def _leave(ctx, user, a, b, today):
    bal = lv.balance(ctx, user, today)
    rows = [{"date": _day(l["date"]), "type": LEAVE_NAME.get(l.get("type"), l.get("type") or "휴가"), "hours": l["hours"],
             **({"half": "오전" if l["half"] == "am" else "오후"} if l.get("half") else {}), "status": l.get("status", "승인")}
            for l in lv.my_leaves(ctx, user["id"]) if a <= l["date"] <= b]
    return {"annual_left_days": bal["annual_left"], "comp_left_hours": bal["comp_balance"], "leaves": rows}


def _ot(ctx, user, a, b):
    rows = [{"date": _day(r["date"]), "time": f"{r['from']}~{r['to']}", "status": r.get("status"), "reason": (r.get("reason") or "")[:80]}
            for r in lv.my_ot(ctx, user["id"]) if a <= r["date"] <= b]
    return {"requests": sorted(rows, key=lambda r: r["date"])}


def _local(local, topic, a, b):
    bag = (local or {}).get(topic)
    if not isinstance(bag, list):
        return {"items": [], "note": LOCAL_NOTE + " 이 질문에는 그 정보가 함께 오지 않았습니다."}
    if topic == "todo":                                   # 투두는 마감일이 없을 수 있어 기간으로 거르지 않는다
        items = [t for t in bag if isinstance(t, dict)][:60]
    else:
        items = [x for x in bag if isinstance(x, dict) and a <= str(x.get("date") or "")[:10] <= b][:80]
    return {"items": items, "note": LOCAL_NOTE}


def lookup(ctx, user, inp: dict, local: dict | None, today: str) -> dict:
    """lookup_my_info 도구 실행. 잘못된 입력이면 {"error": ...} 로 돌려주고 모델이 되묻게 한다."""
    topic = (inp or {}).get("topic")
    if topic not in TOPICS:
        return {"error": f"topic 은 {', '.join(TOPICS)} 중 하나입니다."}
    if topic == "todo":
        return {"topic": topic, **_local(local, topic, today, today)}
    a, b, err = _range(inp or {}, today)
    if err:
        return {"error": err}
    try:
        if topic == "punches":
            data = _punches(ctx, user, a, b)
        elif topic == "week":
            data = _week(ctx, user, a, b)
        elif topic == "leave":
            data = _leave(ctx, user, a, b, today)
        elif topic == "ot":
            data = _ot(ctx, user, a, b)
        else:
            data = _local(local, topic, a, b)
    except Exception as e:                                 # 조회 실패는 답을 막지 않고 모델에 알린다
        return {"error": f"조회하지 못했습니다({type(e).__name__})."}
    return {"topic": topic, "from": _day(a), "to": _day(b), **data}


def _won(v) -> int:
    try:
        return int(round(float(v or 0)))
    except (TypeError, ValueError):
        return 0


def clean_local(raw) -> dict:
    """화면이 보낸 이 기기 요약을 크기·필드만 남겨 받는다(내용은 본인 것, 모델에는 도구 호출 때만 전달)."""
    if not isinstance(raw, dict):
        return {}
    cut = lambda v, n: str(v or "")[:n]
    out = {}
    if isinstance(raw.get("schedule"), list):
        out["schedule"] = [{"date": cut(e.get("date"), 10), "time": cut(e.get("time"), 5), "end": cut(e.get("end"), 5),
                            "all_day": bool(e.get("allDay")), "title": cut(e.get("title"), 80), "kind": cut(e.get("kind"), 20),
                            "place": cut(e.get("client") or e.get("room"), 60)}
                           for e in raw["schedule"][:150] if isinstance(e, dict)]
    if isinstance(raw.get("todo"), list):
        out["todo"] = [{"title": cut(t.get("title"), 80), "done": bool(t.get("done")), "due": cut(t.get("due"), 20),
                        "type": "지시받음" if t.get("kind") == "assigned" else "내 투두", "from": cut(t.get("from"), 40)}
                       for t in raw["todo"][:80] if isinstance(t, dict)]
    if isinstance(raw.get("expense"), list):
        out["expense"] = [{"date": cut(x.get("date"), 10), "label": cut(x.get("label"), 60), "amount": _won(x.get("amt"))}
                          for x in raw["expense"][:150] if isinstance(x, dict)]
    return out
