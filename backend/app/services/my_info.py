"""my AI 근태 질의응답(v4.76, v4.82 서버 조회·다른 사람 조회): AI 가 문맥을 판단해 lookup_my_info 도구로 정보를 조회하고,
그 결과로 답을 만든다. 읽기 전용. 좌표는 돌려주지 않는다.
- '설정 › 내 계정 › my AI 서버 조회 허용'(user.ai_share)을 켠 사람: 서버 기록을 조회한다(출퇴근·주간 근무·휴가·연장·일정·투두).
  켜지 않은 사람: 화면에 불러온 자료(local, 질문과 함께 온 요약)만 보고 답한다.
- 다른 사람(person): 두 사람 모두 허용 + 같은 팀(대표·수퍼관리자는 전체)일 때만(domain/lookup_scope). 조회 사실은 감사 로그.
- 경비는 서버 컬렉션 expenses 의 본인 항목만 조회한다. 다른 사람 경비는 조회하지 않는다.
구현 시점: v4.76 · v4.82
"""
from app.audit import record
from app.domain import lookup_scope as LS
from app.domain.dates import add_days, dow_of, monday_of
from app.services import attendance_service as att
from app.services import leave_ot_service as lv
from app.services import expense_service as EX
from app.services import my_items as MI
from app.services.settings_service import load_cfg

TOPICS = ("punches", "week", "leave", "ot", "schedule", "todo", "expense")
SERVER_TOPICS = ("punches", "week", "leave", "ot", "schedule", "todo")
MAX_DAYS = 366
MAX_WEEKS = 6
LEAVE_NAME = {"연차": "연차", "보상휴가": "보상휴가", "annual": "연차", "comp": "보상휴가"}
DOW = "일월화수목금토"
SHARE_HINT = "설정 › 내 계정 › 'my AI 서버 조회 허용'을 켜면 서버 기록(지난달·다음 달 포함)을 조회할 수 있습니다."
LOCAL_NOTE = "서버 조회를 허용하지 않아 이 기기 화면에 불러온 자료만 보고 답합니다. " + SHARE_HINT
EXP_NOTE = "서버에 저장된 본인 경비입니다."
DENY = {
    "viewer_off": "다른 사람 조회는 본인이 먼저 설정 › 내 계정 › 'my AI 서버 조회 허용'을 켜야 합니다(같은 팀·대표만, 상대도 허용한 경우).",
    "scope": "같은 팀원만 조회할 수 있습니다(대표·수퍼관리자는 전체).",
    "target_off": "그 사람이 'my AI 서버 조회 허용'을 켜지 않아 조회할 수 없습니다.",
}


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


def hm(m):
    """시간 표기(v4.94 카드와 통일): '27.1h(27시간 7분)'"""
    m = int(m or 0)
    long = f"{m // 60}시간 {m % 60}분" if m % 60 else f"{m // 60}시간"
    return f"{m / 60:.1f}h({long})"


_hm = hm


def _punches(ctx, user, a, b):
    out = []
    for p in att.user_punches(ctx, user["id"]):
        x = att._pub(p)
        d = x["t"][:10]
        if a <= d <= b:
            place = "위치 없이 시간만" if x["time_only"] else (x.get("client") or x.get("site") or "")
            out.append({"date": _day(d), "time": x["t"][11:16], "kind": x["kind_name"], "place": place,
                        "status": x["status"], **({"auto": True} if x.get("auto") else {})})
    return {"records": out[-120:], "count": len(out), **({"note": "최근 120건만 보냅니다."} if len(out) > 120 else {})}


def _week(ctx, user, a, b, today):
    from app.services import attendance_report as AR
    ps = att.user_punches(ctx, user["id"])
    live = AR.today_live(ctx, user, ps)                     # v4.94 근무 중인 오늘은 실제 경과
    first = AR.first_day(ps)
    weeks, mon = [], monday_of(a)
    while mon <= b and len(weeks) < MAX_WEEKS:
        w = att.week_view(ctx, user, mon)
        if live is not None:
            for r in w["rows"]:
                if r["day"] == today:
                    w["worked"] += live - r["net"]
                    r["net"] = live
        sun = add_days(mon, 6)
        if first is None or sun < first:                   # 앱 사용 전: 0시간을 미달로 보지 않게
            weeks.append({"week": f"{mon}~{sun}", "no_record": "앱 사용 전(첫 기록 " + (first or "없음") + ")이라 기록이 없습니다. 미달로 판단하지 마세요."})
            mon = add_days(mon, 7)
            continue
        days = [{"day": _day(r["day"]), "in": r.get("t_in"), "out": r.get("t_out"), "work": _hm(r["net"]),
                 **({"ot": _hm(r["ot"])} if r.get("ot") else {}), **({"leave_hours": r["leave_hours"]} if r.get("leave") else {}),
                 **({"field": True} if r.get("field") else {}), **({"late_min": r["late"]} if r.get("late") else {}),
                 **({"early_min": r["early"]} if r.get("early") else {}), **({"holiday": True} if r.get("hol") else {})}
                for r in w["rows"] if a <= r["day"] <= b]
        weeks.append({"week": f"{mon}~{add_days(mon, 6)}", "worked": _hm(w["worked"]), "scheduled": _hm(w["sched"]),
                      "overtime": _hm(w["ot_min"]), "late_days": w["late_days"], "early_days": w["early_days"],
                      "closed": w.get("closed", False), "days": days})
        mon = add_days(mon, 7)
    more = mon <= b
    return {"weeks": weeks, "first_record": first, **({"note": f"주간 근무는 한 번에 {MAX_WEEKS}주까지입니다. 나머지는 기간을 나눠 다시 조회하세요."} if more else {})}


def _leave(ctx, user, a, b, today):
    bal = lv.balance(ctx, user, today)
    rows = [{"date": _day(l["date"]), "type": LEAVE_NAME.get(l.get("type"), l.get("type") or "휴가"), "hours": l["hours"],
             **({"half": "오전" if l["half"] == "am" else "오후"} if l.get("half") else {}), "what": l.get("label"), "status": l.get("status", "승인"),
             **({"can_cancel": True} if l.get("can_cancel") else {})}
            for l in lv.my_leaves(ctx, user["id"]) if a <= l["date"] <= b]
    return {"annual_left_days": bal["annual_left"], "comp_left_hours": bal["comp_balance"], "day_hours": bal["day_hours"], "leaves": rows}


def _ot(ctx, user, a, b):
    rows = [{"date": _day(r["date"]), "time": f"{r['from']}~{r['to']}", "status": r.get("status"), "reason": (r.get("reason") or "")[:80]}
            for r in lv.my_ot(ctx, user["id"]) if a <= r["date"] <= b]
    return {"requests": sorted(rows, key=lambda r: r["date"])}


def _leave_days(ctx, user, a, b):
    return [{"date": _day(l["date"]), "type": LEAVE_NAME.get(l.get("type"), l.get("type") or "휴가"), "hours": l["hours"], "status": l.get("status", "승인")}
            for l in lv.my_leaves(ctx, user["id"]) if a <= l["date"] <= b and l.get("status", "승인") in ("대기", "승인")]


def _pending(ctx, user, a, b):
    out = [f"{_day(r['date'])} 연장 {r['from']}~{r['to']} 승인 대기" for r in lv.my_ot(ctx, user["id"]) if a <= r["date"] <= b and r.get("status") == "대기"]
    out += [f"{_day(l['date'])} {l.get('label') or '휴가'} 승인 대기" for l in lv.my_leaves(ctx, user["id"]) if a <= l["date"] <= b and l.get("status") == "대기"]
    return sorted(out)[:10]


def _schedule(ctx, viewer, target, a, b):
    rows = MI.events(ctx, viewer, target["id"], a, b)
    items = [{"date": _day(e["date"]), "time": e.get("time") or "", "end": e.get("end") or "", "all_day": bool(e.get("allDay")),
              "title": e.get("title") or "", "kind": e.get("kind") or "", "place": e.get("client") or e.get("room") or ""}
             for e in rows]
    kinds = {}
    for e in rows:
        kinds[e.get("kind") or "기타"] = kinds.get(e.get("kind") or "기타", 0) + 1
    return {"items": items[:150], "count": len(items), "by_kind": kinds,
            **({"note": "150건까지만 보냅니다(by_kind 는 전체 기준)."} if len(items) > 150 else {}),
            **({"note": "공개 범위가 '개인'인 일정은 보이지 않습니다."} if viewer["id"] != target["id"] else {})}


def _todo(ctx, target):
    rows = MI.todos(ctx, target)
    items = [{"title": t.get("title") or "", "done": bool(t.get("done")), "due": t.get("due") or "",
              "type": "지시받음" if t.get("kind") == "assigned" else "내 투두", "from": t.get("from") or "", "to": t.get("toName") or ""}
             for t in rows]
    return {"items": items[-80:], "open": sum(1 for t in items if not t["done"]), "done": sum(1 for t in items if t["done"])}


def _local(local, topic, a, b, note):
    bag = (local or {}).get(topic)
    if not isinstance(bag, list):                         # v5.7e 자료가 아예 오지 않음 ≠ 빈 목록. '없다'고 답하지 않는다
        return {"items": [], "missing": True,
                "note": note + " 이 질문에는 그 정보가 함께 오지 않았습니다. 자료가 없다는 뜻이지 기록이 없다는 뜻이 아니므로 '없습니다'라고 답하지 말고, "
                               "캘린더근태 탭을 한 번 열거나 설정 › 내 계정 › 'my AI 서버 조회 허용'을 켜면 볼 수 있다고 안내하세요."}
    if topic == "todo" and (local or {}).get("todo_src") == "brief":      # v5.7e 오늘 안내 카드에 보이는 투두(앞 몇 개 + 전체 수)
        n = (local or {}).get("todo_count")
        items = [t for t in bag if isinstance(t, dict)][:20]
        return {"items": items, "src": "brief", "count": n if isinstance(n, int) and n >= len(items) else len(items),
                "note": note + " 캘린더근태 탭 자료가 없어 오늘 안내 카드에 보이는 투두로 답합니다(카드에는 앞의 몇 개만 있습니다)."}
    if topic in ("todo", "leave_balance"):                # 투두는 마감일이 없을 수 있어 기간으로 거르지 않는다
        items = [t for t in bag if isinstance(t, dict)][:80]
    else:
        items = [x for x in bag if isinstance(x, dict) and a <= str(x.get("date") or "")[:10] <= b][:120]
    return {"items": items, "note": note}


def _find_person(ctx, viewer, name: str):
    """이름(직급이 붙어도 됨)으로 활성 사용자를 찾는다. (사용자, 오류 문구)"""
    q = (name or "").strip()
    if q in ("", "나", "내", "본인", "저"):
        return viewer, ""
    users = [u for u in ctx.repo.find("users") if u.get("status") == "active" and u.get("name")]
    hits = [u for u in users if q == u["name"] or q.split()[0] == u["name"] or q.startswith(u["name"] + " ")]
    if not hits:
        hits = [u for u in users if u["name"] in q]
    if not hits:
        return None, f"'{q}' 이름의 직원을 찾지 못했습니다."
    if len(hits) > 1:
        cands = ", ".join(f"{u['name']}({(u.get('hr') or {}).get('dept') or '-'} {(u.get('hr') or {}).get('rank') or ''})".replace(" )", ")") for u in hits[:5])
        return None, f"같은 이름이 여러 명입니다: {cands}. 부서를 붙여 다시 물어봐 주세요."
    return hits[0], ""


def lookup(ctx, user, inp: dict, local: dict | None, today: str) -> dict:
    """lookup_my_info 도구 실행. 잘못된 입력·권한 없음은 {"error": ...} 로 돌려주고 모델이 안내하게 한다."""
    inp = inp or {}
    topic = inp.get("topic")
    if topic not in TOPICS:
        return {"error": f"topic 은 {', '.join(TOPICS)} 중 하나입니다."}
    target, err = _find_person(ctx, user, inp.get("person") or "")
    if err:
        return {"error": err}
    other = target["id"] != user["id"]
    if other:
        why = LS.check(user, target, load_cfg(ctx.repo)["orgs"])
        if why:
            return {"error": DENY[why]}
        if topic not in SERVER_TOPICS:
            return {"error": "경비는 본인 것만 조회할 수 있습니다."}
    a, b, err = _range(inp, today)
    if err:
        return {"error": err}
    shared = bool(user.get("ai_share"))
    who = {"person": f"{target['name']} {(target.get('hr') or {}).get('rank') or ''}".strip()} if other else {}
    try:
        if topic == "expense":
            data = {"items": EX.lookup_items(ctx, target, a, b), "note": EXP_NOTE}
        elif not shared and not other:                     # 허용 안 함: 화면에 불러온 자료만
            data = _local(local, "week" if topic in ("punches", "week") else topic, a, b, LOCAL_NOTE)
            if topic == "leave" and isinstance((local or {}).get("leave_bal"), dict):
                data["balance"] = local["leave_bal"]
        elif topic == "punches":
            data = _punches(ctx, target, a, b)
            same = _leave_days(ctx, target, a, b)              # v5.3 같은 날 휴가도 함께(한쪽만 말해 모순되지 않게)
            if same:
                data["leaves_same_period"] = same
        elif topic == "week":
            data = _week(ctx, target, a, b, today)
        elif topic == "leave":
            data = _leave(ctx, target, a, b, today)
        elif topic == "ot":
            data = _ot(ctx, target, a, b)
        elif topic == "schedule":
            data = _schedule(ctx, user, target, a, b)
            if not other:                                      # v5.3 같은 기간 대기 중인 내 휴가·연장 신청(일정과 섞지 말고 한 줄로)
                wait = _pending(ctx, target, a, b)
                if wait:
                    data["pending_requests"] = wait
        else:
            data = _todo(ctx, target)
    except Exception as e:                                 # 조회 실패는 답을 막지 않고 모델에 알린다
        return {"error": f"조회하지 못했습니다({type(e).__name__})."}
    if other:
        record(ctx, user, "my AI 다른 사람 조회", target, f"{topic} {a}~{b}")
    rng = {} if topic == "todo" else {"from": _day(a), "to": _day(b)}
    return {"topic": topic, **who, **rng, **data}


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
        if raw.get("todo_src") == "brief":                 # v5.7e 오늘 안내 카드에서 온 투두(앞 몇 개) + 전체 수
            out["todo_src"] = "brief"
            n = raw.get("todo_count")
            out["todo_count"] = n if isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= 1000 else len(out["todo"])
    if isinstance(raw.get("week"), list):                  # 근태 탭에 불러온 주간 근무(허용 안 한 사람용)
        out["week"] = [{"date": cut(d.get("date"), 10), "in": cut(d.get("in"), 5), "out": cut(d.get("out"), 5),
                        "work_min": _won(d.get("work_min")), "ot_min": _won(d.get("ot_min")), "late_min": _won(d.get("late_min"))}
                       for d in raw["week"][:14] if isinstance(d, dict)]
    if isinstance(raw.get("leave"), list):
        out["leave"] = [{"date": cut(x.get("date"), 10), "type": cut(x.get("type"), 10), "hours": _won(x.get("hours")),
                         "status": cut(x.get("status"), 10)} for x in raw["leave"][:60] if isinstance(x, dict)]
    if isinstance(raw.get("leave_bal"), dict):
        out["leave_bal"] = {"annual_left_days": raw["leave_bal"].get("annual_left"), "comp_left_hours": raw["leave_bal"].get("comp_balance")}
    if isinstance(raw.get("ot"), list):
        out["ot"] = [{"date": cut(x.get("date"), 10), "time": cut(x.get("time"), 11), "status": cut(x.get("status"), 10)}
                     for x in raw["ot"][:60] if isinstance(x, dict)]
    if isinstance(raw.get("expense"), list):
        out["expense"] = [{"date": cut(x.get("date"), 10), "label": cut(x.get("label"), 60), "amount": _won(x.get("amt"))}
                          for x in raw["expense"][:150] if isinstance(x, dict)]
    return out
