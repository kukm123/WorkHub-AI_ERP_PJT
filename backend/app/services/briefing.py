"""my AI 오늘 안내(v4.83) — 그날 my AI 첫 화면에 한 번 띄우는 카드.
오늘 휴가(연차·반차·보상휴가 시간과 시각) · 오늘 일정 · 할 투두 · 진행 중 PJT 현황(내 할일·승인 대기)을 서버 기록에서 모은다.
본인 기록만 화면에 보여 주는 것이라 AI 로 보내지 않는다(서버 조회 허용과 무관).
구현 시점: v4.83
"""
from app.domain.dates import add_days, dow_of
from app.domain.regime import regime_of
from app.services import my_items as MI
from app.services import project_service as P
from app.services.settings_service import load_cfg

DOW = "일월화수목금토"
# 저장값은 "연차"·"보상휴가"(leave_ot_service). 예전 키(annual·comp)도 받는다(v4.97: 키가 안 맞아 모두 "휴가"로 나오던 것)
LEAVE_NAME = {"연차": "연차", "보상휴가": "보상휴가", "annual": "연차", "comp": "보상휴가"}


def _hm(t: str, plus_min: int) -> str:
    h, m = map(int, t.split(":"))
    v = h * 60 + m + plus_min
    return f"{v // 60:02d}:{v % 60:02d}"


def _leave_line(l: dict, rg: dict | None) -> dict:
    """오늘 휴가 한 건 → {kind, text, time}. 반차 시각은 근로제도(휴게 끝·시작 기준)로 계산."""
    from app.services.leave_request import unit_of
    name = LEAVE_NAME.get(l.get("type"), "휴가")
    hours = float(l.get("hours") or 0)
    u = unit_of(l) if l.get("type") else ("day" if hours >= 8 else l.get("half") or "pm")
    half = u if u in ("am", "pm") else None
    fixed = rg and rg.get("type") in ("fixed", "flex", "field") and rg.get("brkAt")
    time = ""
    if half == "am":
        label = f"오전 {name}" if name == "보상휴가" else "오전 반차"
        if fixed:
            time = f"{rg['start']}~{_hm(rg['brkAt'], int(rg.get('brk') or 0))} 휴가 · {_hm(rg['brkAt'], int(rg.get('brk') or 0))} 출근"
    elif half == "pm":
        label = f"오후 {name}" if name == "보상휴가" else "오후 반차"
        if fixed:
            time = f"{rg['brkAt']} 퇴근 · {rg['brkAt']}~{rg['end']} 휴가"
    elif u == "day":
        label = f"{name}(종일)"
    else:                                   # v4.98 시간 단위 보상휴가(30분 단위)
        start = l.get("pos") == "start"
        label = f"{name} {hours:g}시간({'출근 늦춤' if start else '일찍 퇴근'})"
        if fixed and rg.get("start") and rg.get("end"):
            mins, b0, b1 = int(round(hours * 60)), rg["brkAt"], _hm(rg["brkAt"], int(rg.get("brk") or 0))
            if start:
                at = _hm(rg["start"], mins)
                at = _hm(at, int(rg.get("brk") or 0)) if at > b0 else at
                time = f"{at} 출근"
            else:
                at = _hm(rg["end"], -mins)
                at = _hm(at, -int(rg.get("brk") or 0)) if at < b1 else at
                time = f"{at} 퇴근"
    status = l.get("status") or "승인"
    return {"label": label, "time": time, "hours": hours, "full": u == "day", "pending": status == "대기", "status": status}


def _due_key(t: dict, today: str):
    d = str(t.get("due") or "")
    return (0, d) if len(d) == 10 and d <= today else (1, d) if len(d) == 10 else (2, d)


def pjt_rows(ctx, user: dict, today: str, limit: int = 5) -> list:
    """본인이 투입된 진행 중 PJT 현황(내 할일·승인 대기·예산 소진율). 오늘 안내와 맞춤 대시보드가 같이 쓴다."""
    pjts = []
    for p in ctx.repo.find("projects", order_by="created_at", desc=True):
        if p.get("closed") or not P.member(p, user["id"]):
            continue
        role = P.acting_role(p, user)
        tasks = ctx.repo.find("tasks", {"pid": p["id"]})
        mine = [t for t in tasks if t.get("asg") == user["id"] and t.get("status") != "done"]
        rows = P.budget_rows(ctx, p)
        A, Sp = sum(r["alloc"] for r in rows), sum(r["spent"] for r in rows)
        wait = 0
        if role == "PM":
            wait = (sum(1 for o in ctx.repo.find("orders", {"pid": p["id"]}) if o.get("status") == "요청")
                    + sum(1 for g in ctx.repo.find("gates", {"pid": p["id"]}) if g.get("status") == "대기")
                    + sum(1 for x in ctx.repo.find("proposals", {"pid": p["id"]}) if x.get("status") == "대기"))
        pjts.append({"id": p["id"], "title": P.title_of(p), "code": p["code"], "role": role or "", "phase": P.phase_now(p),
                     "pct": round(Sp / A * 100) if A else 0, "warn": any(r["alloc"] and r["spent"] / r["alloc"] >= .8 for r in rows),
                     "my_tasks": len(mine), "late_tasks": sum(1 for t in mine if t.get("due") and t["due"] < today),
                     "due_today": sum(1 for t in mine if t.get("due") == today), "approvals": wait})
        if len(pjts) >= limit:
            break
    return pjts


def build(ctx, user: dict, today: str | None = None) -> dict:
    today = today or ctx.clock.today()
    cfg = load_cfg(ctx.repo)
    rg = regime_of(cfg, user.get("hr") or {})
    hr = user.get("hr") or {}

    leaves = [_leave_line(l, rg) for l in ctx.repo.find("leaves", {"uid": user["id"]})
              if l.get("date") == today and l.get("status") not in ("반려", "취소")]
    full_off = any(x["full"] and not x["pending"] for x in leaves)

    events = MI.events(ctx, user, user["id"], today, today)
    sched = [{"time": "종일" if e.get("allDay") or not e.get("time") else e["time"] + (f"~{e['end']}" if e.get("end") else ""),
              "title": e.get("title") or "", "place": e.get("client") or e.get("room") or ""} for e in events][:8]

    todos = [t for t in MI.todos(ctx, user) if not t.get("done")]
    todos.sort(key=lambda t: _due_key(t, today))
    todo_rows = [{"title": t.get("title") or "", "due": t.get("due") or "", "from": t.get("from") or "",
                  "late": len(str(t.get("due") or "")) == 10 and t["due"] < today, "today": t.get("due") == today}
                 for t in todos][:6]

    pjts = pjt_rows(ctx, user, today)

    rank = hr.get("rank") or ""
    return {
        "date": today, "dow": DOW[dow_of(today)], "name": user.get("name") or "", "rank": rank,
        "leaves": leaves, "off": full_off, "schedule": sched, "schedule_count": len(events),
        "todos": todo_rows, "todo_count": len(todos), "pjts": pjts,
        "tomorrow": add_days(today, 1),
    }
