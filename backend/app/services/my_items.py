"""일정·투두 서버 저장(v4.82) — 예전엔 브라우저(localStorage)에만 있던 것을 서버(Firestore 컬렉션)로 옮긴다.
- 컬렉션: cal_events(일정) · my_todos(투두). 문서 번호 = '<YYMMDD>_<이메일아이디>_<####>'(repos/doc_id.py).
- 일정: 내 것만 추가·삭제. 남의 캘린더는 활성 조직원이면 볼 수 있되 공개 범위(vis)로 거른다(개인 숨김 · 내본부 · 특정인 · 전사).
- 투두: 'mine'(내가 기록) / 'assigned'(지시받음). 지시할 수 있는 사람(todo_assign)에게 to 를 지정하면 그 사람 목록에
  'assigned' 사본을 만들고, 완료 체크는 원본·사본이 함께 바뀐다. 지시받은 투두는 삭제할 수 없다.
- 표준 업무 시간(wbs)은 AI 가 처음 정한 값(wbsFrom='ai')만 한 번 들어가고 이후 바꿀 수 없다.
구현 시점: v4.82
"""
from app.audit import record
from app.domain.calendar_view import division_id
from app.domain.todo_assign import assignable_ids
from app.errors import AppError, bad_request, forbidden, not_found
from app.services.settings_service import load_cfg

EV, TD = "cal_events", "my_todos"
VIS_HIDDEN = ("개인", "개인(비공개)")
WBS_LOCKED = "표준 업무 시간(WBS)은 임의로 수정할 수 없습니다."
MAX_IMPORT_EV, MAX_IMPORT_TD = 3000, 500


def _cut(v, n):
    return str(v or "")[:n]


def _today(ctx):
    return ctx.clock.now().date().isoformat()


def new_id(ctx, coll: str, owner: dict) -> str:
    """공통 문서 번호(v4.84) '<이메일>_<event|todo>_<YYMMDD>_<####>' — 주인 이메일(없으면 id)."""
    return ctx.repo.new_id(coll, email=owner.get("email") or owner["id"])


def _user(ctx, uid):
    u = ctx.repo.get("users", uid)
    if not u or u.get("status") != "active":
        raise not_found("사용자를 찾을 수 없습니다.")
    return u


# ---------- 일정 ----------
def _ev_row(ev: dict) -> dict:
    date = _cut(ev.get("date"), 10)
    if len(date) != 10:
        raise bad_request("일정 날짜(YYYY-MM-DD)가 필요합니다.")
    return {
        "series": _cut(ev.get("series"), 40), "date": date, "time": _cut(ev.get("time"), 5), "end": _cut(ev.get("end"), 5),
        "allDay": bool(ev.get("allDay")), "title": _cut(ev.get("title"), 80), "scope": _cut(ev.get("scope"), 20),
        "kind": _cut(ev.get("kind"), 20), "client": _cut(ev.get("client"), 80), "gcal": bool(ev.get("gcal")),
        "room": _cut(ev.get("room"), 40), "vis": _cut(ev.get("vis"), 20), "who": _cut(ev.get("who"), 80),
        "people": _cut(ev.get("people"), 80), "detail": _cut(ev.get("detail"), 500),
        "spanFrom": _cut(ev.get("spanFrom") or date, 10), "spanTo": _cut(ev.get("spanTo") or date, 10),
        "spanStart": _cut(ev.get("spanStart"), 5), "spanEnd": _cut(ev.get("spanEnd"), 5), "spanAll": bool(ev.get("spanAll")),
    }


def can_see_event(ev: dict, viewer: dict, owner: dict, orgs: list) -> bool:
    """다른 사람 일정 중 viewer 가 볼 수 있는 것(화면 att.js canSee 와 같은 규칙)."""
    vis = ev.get("vis") or "전사"
    if vis in VIS_HIDDEN:
        return False
    if vis == "전사":
        return True
    if vis == "내본부":
        a = division_id(orgs, (viewer.get("hr") or {}).get("org"))
        return bool(a) and a == division_id(orgs, (owner.get("hr") or {}).get("org"))
    if vis == "특정인":
        me = viewer.get("name") or ""
        return bool(me) and me in f"{ev.get('who') or ''} {ev.get('people') or ''}"
    return False


def _pub(x):
    return {k: v for k, v in x.items() if k != "uid"}


def events(ctx, viewer: dict, uid: str, a: str, b: str) -> list:
    rows = [x for x in ctx.repo.find(EV, where={"uid": uid}) if a <= x["date"] <= b]
    if uid != viewer["id"]:
        owner = _user(ctx, uid)
        orgs = load_cfg(ctx.repo)["orgs"]
        rows = [x for x in rows if can_see_event(x, viewer, owner, orgs)]
    rows.sort(key=lambda x: (x["date"], x.get("time") or ""))
    return [_pub(x) for x in rows]


def add_events(ctx, user: dict, evs: list) -> list:
    if not evs:
        raise bad_request("일정이 없습니다.")
    if len(evs) > 400:
        raise bad_request("한 번에 400일까지 등록할 수 있습니다.")
    from app.services.entry_service import room_clash      # v4.96 회의실 중복은 서버도 막는다(예전엔 화면만 검사)
    rows = [_ev_row(ev) for ev in evs]
    for room in {r["room"] for r in rows if r["room"]}:
        msg = room_clash(ctx, [r for r in rows if r["room"] == room], room)
        if msg:
            raise AppError(409, "room_taken", msg)
    out = []
    with ctx.repo.atomic():
        for ev in evs:
            out.append(ctx.repo.put(EV, new_id(ctx, EV, user), {"uid": user["id"], **_ev_row(ev), "t": ctx.clock.now().isoformat()}))
    return [_pub(x) for x in out]


def remove_event(ctx, user: dict, eid: str) -> dict:
    hit = ctx.repo.get(EV, eid)
    if not hit or hit.get("uid") != user["id"]:
        raise not_found("일정을 찾을 수 없습니다.")
    mine = ctx.repo.find(EV, where={"uid": user["id"]})
    gone = [x["id"] for x in mine if (x.get("series") == hit["series"] if hit.get("series") else x["id"] == eid)]
    with ctx.repo.atomic():
        for i in gone:
            ctx.repo.delete(EV, i)
    return {"removed": len(gone)}


def patch_event(ctx, user: dict, eid: str, body: dict) -> dict:
    """v5.4 저장된 내 일정의 제목·시각 수정(my AI 확인 카드 [실행] 뒤). 여러 날 일정(series)은 제목만 함께 바꾼다.
    v5.5 카드 양식에서 날짜(date)·종일(allDay)도 고친다(하루 일정만, 지난 날짜로는 옮기지 않는다)."""
    import re
    from app.services.entry_service import _occ
    hit = ctx.repo.get(EV, eid)
    if not hit or hit.get("uid") != user["id"]:
        raise not_found("일정을 찾을 수 없습니다.")
    upd = {}
    if body.get("title") is not None:
        t = _cut(body["title"], 80)
        if not t:
            raise bad_request("일정 제목을 입력하세요.")
        upd["title"] = t
    day = body.get("date")
    if day is not None and _cut(day, 10) != hit.get("date"):
        if hit.get("series"):
            raise bad_request("여러 날 일정의 날짜는 캘린더근태 화면에서 고쳐 주세요.")
        day = _cut(day, 10)
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            raise bad_request("날짜(YYYY-MM-DD)를 확인하세요.")
        if day < _today(ctx):
            raise bad_request("지난 날짜로는 일정을 옮기지 않습니다.")
        upd.update(date=day, spanFrom=day, spanTo=day)
    tm, en = body.get("time"), body.get("end")
    if body.get("allDay") is True:
        if hit.get("series"):
            raise bad_request("여러 날 일정의 시각은 캘린더근태 화면에서 고쳐 주세요.")
        if not hit.get("allDay"):
            upd.update(time="", end="", allDay=True, spanStart="", spanEnd="", spanAll=True)
    elif tm is not None or en is not None:
        if hit.get("series"):
            raise bad_request("여러 날 일정의 시각은 캘린더근태 화면에서 고쳐 주세요.")
        tm, en = _cut(tm if tm is not None else hit.get("time"), 5), _cut(en if en is not None else hit.get("end"), 5)
        if not (re.fullmatch(r"\d{2}:\d{2}", tm or "") and re.fullmatch(r"\d{2}:\d{2}", en or "")) or en <= tm:
            raise bad_request("시작·끝 시각(HH:MM)을 확인하세요. 끝이 시작보다 늦어야 합니다.")
        upd.update(time=tm, end=en, allDay=False, spanStart=tm, spanEnd=en, spanAll=False)
    room = hit.get("room") or ""
    if room and {"date", "time", "allDay"} & set(upd):             # 옮긴 날·시간에 같은 회의실이 잡혀 있으면 막는다
        me = _occ({**hit, **upd})
        on = upd.get("date") or hit["date"]
        for e in ctx.repo.find(EV):
            if e["id"] != eid and (e.get("room") or "") == room and e.get("date") == on:
                o = _occ(e)
                if me and o and me[0] < o[1] and o[0] < me[1]:
                    raise AppError(409, "room_taken", f"{room}은 같은 시간에 이미 예약되어 있습니다.")
    if not upd:
        return _pub(hit)
    ids = [x["id"] for x in ctx.repo.find(EV, where={"uid": user["id"]}) if hit.get("series") and x.get("series") == hit["series"]] or [eid]
    with ctx.repo.atomic():
        for i in ids:
            ctx.repo.update(EV, i, upd)
    return _pub(ctx.repo.get(EV, eid))


# ---------- 투두 ----------
def _label(u):
    rank = (u.get("hr") or {}).get("rank") or ""
    return f"{u.get('name') or ''} {rank}".strip()


def todos(ctx, user: dict) -> list:
    rows = ctx.repo.find(TD, where={"uid": user["id"]})
    rows.sort(key=lambda x: x.get("t") or "")
    return [_pub(x) for x in rows]


def _get_todo(ctx, user, tid):
    t = ctx.repo.get(TD, tid)
    if not t or t.get("uid") != user["id"]:
        raise not_found("투두를 찾을 수 없습니다.")
    return t


def _wbs(body):
    if body.get("wbsFrom") != "ai":
        return None
    try:
        n = float(body.get("wbs"))
    except (TypeError, ValueError):
        return None
    return round(n, 1) if n >= 0 else None


def add_todo(ctx, user: dict, body: dict) -> dict:
    title = _cut(body.get("title"), 80).strip()
    if not title:
        raise bad_request("투두 내용을 입력하세요.")
    now = ctx.clock.now().isoformat()
    x = {"uid": user["id"], "kind": "mine", "title": title, "done": False, "due": _cut(body.get("due"), 20),
         "to": "", "toName": "", "t": now}
    if body.get("detail"):
        x["detail"] = _cut(body["detail"], 500)
    w = _wbs(body)
    if w is not None:
        x["wbs"] = w
    to = body.get("to") or ""
    with ctx.repo.atomic():
        if to:
            users = ctx.repo.find("users")
            if to not in assignable_ids(user, users, load_cfg(ctx.repo)["orgs"]):
                raise forbidden("이 사람에게는 투두를 지시할 수 없습니다.", "not_assignable")
            target = _user(ctx, to)
            x["to"], x["toName"] = to, _cut(body.get("toName") or _label(target), 40)
        t = ctx.repo.put(TD, new_id(ctx, TD, user), x)
        if to:
            c = ctx.repo.put(TD, new_id(ctx, TD, target), {"uid": to, "kind": "assigned", "title": title, "done": False,
                                                           "due": x["due"], "from": _label(user), "from_uid": user["id"],
                                                           "src": t["id"], "t": now})
            t = ctx.repo.update(TD, t["id"], {"copy": c["id"]})
    return _pub(t)


def patch_todo(ctx, user: dict, tid: str, body: dict) -> dict:
    t = _get_todo(ctx, user, tid)
    if t.get("kind") == "assigned":
        raise forbidden("지시받은 투두는 완료 체크만 할 수 있습니다.", "assigned_todo")
    upd = {}
    for k, n in (("title", 80), ("due", 20), ("detail", 500), ("date", 10), ("span", 40)):
        if k in body and body[k] is not None:
            upd[k] = _cut(body[k], n)
    if "wbs" in body:
        if t.get("wbs") is not None:
            if body.get("wbs") is not None and float(body["wbs"]) != float(t["wbs"]):
                raise AppError(409, "wbs_locked", WBS_LOCKED)
        else:
            w = _wbs(body)
            if w is not None:
                upd["wbs"] = w
    if not upd:
        return _pub(t)
    t = ctx.repo.update(TD, tid, upd)
    if t.get("copy") and ctx.repo.get(TD, t["copy"]) and ({"title", "due"} & set(upd)):
        ctx.repo.update(TD, t["copy"], {k: upd[k] for k in ("title", "due") if k in upd})
    return _pub(t)


def toggle_todo(ctx, user: dict, tid: str) -> dict:
    t = _get_todo(ctx, user, tid)
    done = not t.get("done")
    with ctx.repo.atomic():
        t = ctx.repo.update(TD, tid, {"done": done})
        other = t.get("src") or t.get("copy")          # 지시한 사람·받은 사람 쪽도 같이
        if other and ctx.repo.get(TD, other):
            ctx.repo.update(TD, other, {"done": done})
    return _pub(t)


def remove_todo(ctx, user: dict, tid: str) -> dict:
    t = _get_todo(ctx, user, tid)
    if t.get("kind") == "assigned":
        raise forbidden("지시받은 투두는 삭제할 수 없습니다.", "assigned_todo")
    with ctx.repo.atomic():
        ctx.repo.delete(TD, tid)
        if t.get("copy") and ctx.repo.get(TD, t["copy"]):
            ctx.repo.delete(TD, t["copy"])
    return {"ok": True}


# ---------- 이 브라우저에 있던 기록 옮기기(한 번) ----------
def import_local(ctx, user: dict, cal: list, todo: list) -> dict:
    """예전 로컬 저장분을 서버로 옮긴다(기기마다 한 번). 이미 서버에 같은 일정(날짜·시각·제목)·투두(제목)가 있으면 건너뛰어
    여러 기기에서 옮겨도 중복되지 않는다. 시연용 '지시받은 투두'는 옮기지 않는다."""
    have_ev = {(x["date"], x.get("time") or "", x.get("title") or "") for x in ctx.repo.find(EV, where={"uid": user["id"]})}
    have_td = {x.get("title") or "" for x in ctx.repo.find(TD, where={"uid": user["id"]})}
    evs, tds = [], []
    for e in (cal or [])[:MAX_IMPORT_EV]:
        if isinstance(e, dict) and len(str(e.get("date") or "")) == 10:
            k = (str(e["date"])[:10], _cut(e.get("time"), 5), _cut(e.get("title"), 80))
            if k not in have_ev:
                have_ev.add(k); evs.append(e)
    for t in (todo or [])[:MAX_IMPORT_TD]:
        title = _cut((t or {}).get("title"), 80).strip() if isinstance(t, dict) else ""
        if title and t.get("kind") != "assigned" and title not in have_td:
            have_td.add(title); tds.append(t)
    if not evs and not tds:
        return {"events": 0, "todos": 0}
    now = ctx.clock.now().isoformat()
    with ctx.repo.atomic():
        for e in evs:
            ctx.repo.put(EV, new_id(ctx, EV, user), {"uid": user["id"], **_ev_row(e), "t": now})
        for t in tds:
            x = {"uid": user["id"], "kind": "mine", "title": _cut(t.get("title"), 80), "done": bool(t.get("done")),
                 "due": _cut(t.get("due"), 20), "to": "", "toName": _cut(t.get("toName"), 40), "t": now}
            for k, n in (("detail", 500), ("date", 10), ("span", 40)):
                if t.get(k):
                    x[k] = _cut(t[k], n)
            if isinstance(t.get("wbs"), (int, float)):
                x["wbs"] = round(float(t["wbs"]), 1)
            ctx.repo.put(TD, new_id(ctx, TD, user), x)
        ctx.repo.update("users", user["id"], {"ext_imported": now})
    record(ctx, user, "일정·투두 서버로 옮김", user, f"일정 {len(evs)}건 · 투두 {len(tds)}건")
    return {"events": len(evs), "todos": len(tds)}
