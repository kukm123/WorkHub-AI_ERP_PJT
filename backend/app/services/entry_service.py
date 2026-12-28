"""my AI 일정·투두 등록(v4.96): AI 가 대화에서 알아낸 항목을 propose_entry 로 넘기면 서버가 다듬고 검사한다.
- 빠진 필수 항목이 있으면 카드를 만들지 않고 missing 을 돌려줘 모델이 한두 개씩 되묻게 한다.
  v5.0: 일정 구분·종류를 말하지 않았으면 묻지 않고 내부·일반으로 채운다(카드의 [수정]이나 다음 말로 바꾼다).
- 규칙 위반(종류·시간 단위·연속 10일·회의실 중복·지시 권한)은 error 로 돌려줘 모델이 그대로 안내한다.
- 다 갖춰지면 등록 양식(entry)을 돌려준다. 저장은 하지 않는다: 사용자가 카드에서 [입력]을 눌러야 기존 저장 API 로 들어간다.
일정 규칙은 화면 calForm.js(checkForm)와 같다. v5.3 반복 일정(매일·매주)은 끝 날짜까지 날짜를 펼쳐 카드에 보여 준다(저장은 [입력] 뒤).
구현 시점: v4.96
"""
import re

from app.domain.dates import add_days, dow_of
from app.domain.todo_assign import assignable_ids
from app.services.settings_service import load_cfg

KINDS = {"내부": ["사내미팅", "거래처 미팅", "원격점검", "일반", "휴가", "기타"],
         "외부": ["일반 미팅", "거래처 미팅", "방문점검", "일반", "기타", "상주근무"]}
CLIENT_KINDS = {"거래처 미팅", "방문점검", "원격점검", "상주근무"}
NO_ROOM = {"방문점검", "원격점검", "상주근무"}
ROOMS = ["10층 베란다", "10층 라라", "10층 그린룸", "10층 에어", "10층 탈건", "10층 휴게실", "11층 1호기", "11층 2호기", "세라젬룸"]
VIS = ["전사", "내본부", "특정인", "개인(비공개)"]
MAX_DAYS = 10

LABEL = {"scope": "구분(내부·외부)", "kind": "일정 종류", "title": "제목", "date": "날짜", "time": "시간(시작~종료, 또는 종일)",
         "client": "거래처", "who": "특정인(공개 대상)", "repeat_until": "반복 끝 날짜(예: 1월 말까지, 4주 동안)"}
MAX_REPEAT = 60                                         # v5.3 반복 일정은 한 번에 60회까지(일정 저장 API 는 400일까지)


def room_in(text: str) -> str:
    """v5.5b 문장 속 회의실 이름('그린룸'·'11층 1호기'·'라라') → 목록의 회의실. 없거나 여럿이면 ''."""
    t = (text or "").replace(" ", "")
    hits = [r for r in ROOMS if r.replace(" ", "") in t] or [r for r in ROOMS if re.search(r"(?<![가-힣])" + re.escape(r.split()[-1]) + r"(?=$|[^가-힣]|에서|에|으로|로|을|를|은|는|이|가|도|과|와|랑)", text or "")]
    return hits[0] if len(hits) == 1 else ""


def people_in(ctx, user, text: str) -> list:
    """v5.5b 문장 속 재직자 이름(본인 제외). 이름은 두 글자 이상만 본다."""
    out = []
    for u in ctx.repo.find("users"):
        n = u.get("name") or ""
        if u.get("status") == "active" and len(n) >= 2 and u["id"] != user["id"] and n in (text or "") and n not in out:
            out.append(n)
    return out


def _s(v, n=80) -> str:
    return str(v or "").strip()[:n]


def norm_date(v, today: str):
    """YYYY-MM-DD · 오늘·내일·모레 · M/D · M월 D일 → YYYY-MM-DD (연도 없으면 지난 날짜는 내년)."""
    s = _s(v, 20).replace(" ", "")
    if not s:
        return None
    rel = {"오늘": 0, "내일": 1, "모레": 2, "글피": 3}
    if s in rel:
        return add_days(today, rel[s])
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return s
    m = re.fullmatch(r"(\d{1,2})[/.월-](\d{1,2})일?", s)
    if not m:
        return None
    mo, d = int(m.group(1)), int(m.group(2))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    y = int(today[:4])
    out = f"{y}-{mo:02d}-{d:02d}"
    return f"{y + 1}-{mo:02d}-{d:02d}" if out < today else out


def norm_time(v):
    """'14:00' · '14' · '9:30' → 'HH:MM'. 분은 00·30 만(화면 규칙). 틀리면 ('', 오류)."""
    s = _s(v, 8).replace(" ", "")
    if not s:
        return "", None
    m = re.fullmatch(r"(\d{1,2})(?::(\d{2}))?", s)
    if not m:
        return "", "시각은 HH:MM 으로 주세요."
    h, mi = int(m.group(1)), int(m.group(2) or 0)
    if h > 23 or mi not in (0, 30):
        return "", "일정 시각은 정시 또는 30분 단위입니다(예: 14:00, 14:30)."
    return f"{h:02d}:{mi:02d}", None


def _mins(t: str) -> int:
    return int(t[:2]) * 60 + int(t[3:5])


def _occ(e: dict):
    if e.get("allDay"):
        return 0, 1440
    if not e.get("time"):
        return None
    a = _mins(e["time"] if e["time"] != "24:00" else "23:30")
    b = 1440 if e.get("end") == "24:00" else (_mins(e["end"]) if e.get("end") else a + 30)
    return (a, b) if b > a else None


def day_slices(f: dict) -> list:
    """화면 daySlices 와 같다: 가운데 날은 종일, 첫날·마지막 날은 시작·종료 시각."""
    days, d = [], f["start"]
    while d <= f["end"] and len(days) <= MAX_DAYS:
        days.append(d)
        d = add_days(d, 1)
    span = {"spanFrom": f["start"], "spanTo": f["end"], "spanStart": "" if f["allDay"] else f["startTime"],
            "spanEnd": "" if f["allDay"] else f["endTime"], "spanAll": bool(f["allDay"])}
    out = []
    for date in days:
        mid = date not in (f["start"], f["end"])
        if f["allDay"] or mid:
            out.append({**span, "date": date, "time": "", "end": "", "allDay": True})
        elif f["start"] == f["end"]:
            out.append({**span, "date": date, "time": f["startTime"], "end": f["endTime"], "allDay": False})
        elif date == f["start"]:
            out.append({**span, "date": date, "time": f["startTime"], "end": "24:00", "allDay": False})
        else:
            out.append({**span, "date": date, "time": "00:00", "end": f["endTime"], "allDay": False})
    return out


def room_clash(ctx, slices: list, room: str, skip_uid=None) -> str:
    """같은 회의실·같은 날·겹치는 시간 → 안내 문구. 회의실은 회사 공용이라 모든 사람의 일정을 본다."""
    if not room:
        return ""
    days = {s["date"] for s in slices}
    others = [e for e in ctx.repo.find("cal_events") if (e.get("room") or "") == room and e.get("date") in days]
    for s in slices:
        mine = _occ(s)
        if not mine:
            continue
        for e in others:
            if e["date"] != s["date"]:
                continue
            o = _occ(e)
            if o and mine[0] < o[1] and o[0] < mine[1]:
                return f"{room}은 같은 시간에 이미 예약되어 있습니다."
    return ""


def check_schedule(f: dict) -> str:
    """화면 checkForm 과 같은 규칙. 통과하면 ''."""
    scope = "외부" if f.get("scope") == "외부" else "내부"
    if f.get("kind") not in KINDS[scope]:
        return f"일정 종류는 {scope}: {'·'.join(KINDS[scope])} 중 하나입니다."
    if not _s(f.get("title")):
        return "제목을 입력하세요."
    if not f.get("start") or not f.get("end"):
        return "일정 날짜를 입력하세요."
    if f["end"] < f["start"]:
        return "종료일은 시작일 이후여야 합니다."
    if add_days(f["start"], MAX_DAYS - 1) < f["end"]:
        return f"일정은 연속 {MAX_DAYS}일까지 등록합니다."
    if not f.get("allDay"):
        a, ea = norm_time(f.get("startTime"))
        b, eb = norm_time(f.get("endTime"))
        if ea or eb or not a or not b:
            return ea or eb or "일정 시간은 시와 분(00 또는 30)으로 고르세요."
        if f["start"] == f["end"] and _mins(b) <= _mins(a):
            return "종료 시각은 시작 시각보다 뒤여야 합니다."
    if f.get("kind") in CLIENT_KINDS and not _s(f.get("client")):
        return "거래처를 입력하세요."
    if f.get("room") and f["room"] not in ROOMS:
        return f"회의실은 {', '.join(ROOMS)} 중에서 고릅니다."
    if (f.get("vis") or "전사") not in VIS:
        return "공개 범위는 전사·내본부·특정인·개인(비공개) 중 하나입니다."
    if f.get("vis") == "특정인" and not _s(f.get("who")):
        return "특정인을 입력하세요."
    return ""


def _schedule(ctx, inp: dict, today: str) -> dict:
    start = norm_date(inp.get("date"), today)
    end = norm_date(inp.get("end_date"), today) or start
    all_day = bool(inp.get("all_day"))
    st, e1 = norm_time(inp.get("start_time"))
    et, e2 = norm_time(inp.get("end_time"))
    if e1 or e2:
        return {"error": e1 or e2}
    if st and not et and not all_day:                     # 끝을 말하지 않으면 1시간
        m = _mins(st) + 60
        et = f"{min(m, 1410) // 60:02d}:{min(m, 1410) % 60:02d}"
    scope = _s(inp.get("scope"), 4)
    kind = _s(inp.get("event_kind"), 20)
    if scope not in KINDS:
        scope = ""
    filled = [n for n, v in (("구분 내부", scope or kind), ("종류 일반", kind)) if not v]   # 기본값으로 채운 것(모델에 알림)
    if not scope and kind:                                # 종류로 구분이 하나로 정해지면 채운다
        hits = [k for k, v in KINDS.items() if kind in v]
        scope = hits[0] if len(hits) == 1 else ""
    scope = scope or "내부"                               # v5.0 말하지 않았으면 내부
    kind = kind or "일반"                                 # v5.0 말하지 않았으면 일반(내부·외부 모두 있는 종류)
    room = _s(inp.get("room"), 40)
    if room and room not in ROOMS:                        # '그린룸'처럼 줄여 말해도 찾아 준다
        hit = [r for r in ROOMS if room.replace(" ", "") in r.replace(" ", "")]
        room = hit[0] if len(hit) == 1 else room
    f = {"type": "schedule", "scope": scope, "kind": kind, "title": _s(inp.get("title")), "start": start or "", "end": end or "",
         "startTime": st or "", "endTime": et or "", "allDay": all_day, "client": _s(inp.get("client")),
         "room": "" if kind in NO_ROOM else room, "vis": _s(inp.get("vis"), 20) or "전사", "who": _s(inp.get("who")),
         "people": _s(inp.get("people")), "detail": _s(inp.get("detail"), 500)}
    rep = _s(inp.get("repeat"), 10)
    if rep in ("daily", "weekly") and not f["start"]:     # '매주 월요일 회의' 처럼 시작일이 없으면 다가오는 그 요일부터
        wds = [w for w in _s(inp.get("repeat_weekdays"), 20) if w in WD] or (list("월화수목금") if rep == "daily" else [])
        if wds:
            d = today
            while WD[(dow_of(d) + 6) % 7] not in wds:
                d = add_days(d, 1)
            f["start"] = f["end"] = d
    missing = [k for k in ("title", "date") if not (f["start"] if k == "date" else f[k])]
    if rep in ("daily", "weekly") and f["start"]:
        until = norm_date(inp.get("repeat_until"), today)
        if not until:
            missing.append("repeat_until")
        else:
            dates, err = _repeat_dates(f["start"], until, rep, _s(inp.get("repeat_weekdays"), 20))
            if err:
                return {"error": err, "partial": f}
            f["repeat"], f["dates"], f["end"] = rep, dates, f["start"]
    if f["start"] and not all_day and not st:
        missing.append("time")
    if kind in CLIENT_KINDS and not f["client"]:
        missing.append("client")
    if f["vis"] == "특정인" and not f["who"]:
        missing.append("who")
    if missing:
        return {"missing": missing, "partial": f}
    bad = check_schedule(f)
    if not bad and f["start"] < today:
        bad = "지난 날짜에는 일정을 등록하지 않습니다."
    if not bad:
        sl = day_slices(f)
        if f.get("dates"):
            sl = [{**sl[0], "date": d} for d in f["dates"]]
        bad = room_clash(ctx, sl, f["room"])
    return {"error": bad, "partial": f} if bad else {"entry": f, "filled": filled}


WD = "월화수목금토일"


def _repeat_dates(start: str, until: str, rep: str, wds: str):
    """반복 날짜: daily = 평일 매일, weekly = 그 요일(들) 매주. (날짜 목록, 오류)"""
    if until < start:
        return [], "반복 끝 날짜는 시작일 이후여야 합니다."
    if add_days(start, 400) < until:
        return [], "반복 일정은 400일 안에서 끝 날짜를 정해 주세요."
    days = [w for w in wds if w in WD] or [WD[(dow_of(start) + 6) % 7]]
    out, d = [], start
    while d <= until:
        wd = WD[(dow_of(d) + 6) % 7]
        if (rep == "daily" and wd not in "토일") or (rep == "weekly" and wd in days):
            out.append(d)
        d = add_days(d, 1)
    if not out:
        return [], "그 기간에 반복할 날이 없습니다."
    if len(out) > MAX_REPEAT:
        return [], f"반복 일정은 한 번에 {MAX_REPEAT}회까지입니다. 끝 날짜를 앞당겨 주세요."
    return out, ""


def _find_assignee(ctx, user, name: str):
    """이름(직급 붙어도 됨) → (사용자, 오류). 지시할 수 있는 사람만."""
    q = _s(name, 40)
    users = [u for u in ctx.repo.find("users") if u.get("status") == "active" and u.get("name")]
    hits = [u for u in users if q == u["name"] or q.split()[0] == u["name"] or q.startswith(u["name"])] or \
           [u for u in users if u["name"] in q]
    if not hits:
        return None, f"'{q}' 이름의 직원을 찾지 못했습니다."
    if len(hits) > 1:
        return None, "같은 이름이 여러 명입니다: " + ", ".join(f"{u['name']}({(u.get('hr') or {}).get('dept') or '-'})" for u in hits[:5])
    u = hits[0]
    if u["id"] == user["id"]:
        return None, ""
    if u["id"] not in assignable_ids(user, ctx.repo.find("users"), load_cfg(ctx.repo)["orgs"]):
        return None, f"{u['name']}님에게는 투두를 지시·요청할 수 없습니다(팀원끼리, 팀장→팀원, 본부장→팀장·팀원, 대표→전사)."
    return u, ""


def _label(u) -> str:
    rank = (u.get("hr") or {}).get("rank") or ""
    return f"{u.get('name') or ''} {rank}".strip()


def _todo(ctx, user, inp: dict, today: str) -> dict:
    title = _s(inp.get("title"))
    date = norm_date(inp.get("date"), today) or today
    due = norm_date(inp.get("due"), today) or date
    f = {"type": "todo", "title": title, "date": date, "due": due, "detail": _s(inp.get("detail"), 500), "to": "", "toName": ""}
    try:
        w = float(inp.get("wbs_hours"))
        if 0 < w <= 200:
            f["wbs"] = round(w, 1)
    except (TypeError, ValueError):
        pass
    if not title:
        return {"missing": ["title"], "partial": f}
    if due < date:
        return {"error": "기한은 시작 날짜 이후여야 합니다.", "partial": f}
    if _s(inp.get("assignee")):
        u, err = _find_assignee(ctx, user, inp["assignee"])
        if err:
            return {"error": err, "partial": f}
        if u:
            f["to"], f["toName"] = u["id"], _label(u)
    return {"entry": f}


def propose(ctx, user, inp: dict, today: str) -> dict:
    """propose_entry 도구 실행 → {"entry"} | {"missing", "partial"} | {"error", "partial"}"""
    inp = inp or {}
    t = inp.get("type")
    if t == "schedule":
        return _schedule(ctx, inp, today)
    if t == "todo":
        return _todo(ctx, user, inp, today)
    return {"error": "type 은 schedule(일정) 또는 todo(투두)입니다."}


def tool_result(r: dict) -> dict:
    """모델에 돌려줄 결과(다음 말을 정하게)."""
    if r.get("entry"):
        filled = f"말하지 않은 값은 {'·'.join(r['filled'])}(으)로 채웠음(바꾸려면 말하거나 [수정]). " if r.get("filled") else ""
        return {"ok": True, "note": "등록 양식 카드를 사용자에게 보여 줌. 아직 저장 안 됨: 사용자가 카드의 [입력]을 누르거나 '입력'·'응'이라고 답하면 저장된다. "
                                    + filled + "양식 내용을 다시 나열하지 말고 '아래 양식을 확인하고 [입력]을 누르거나 \'입력\'이라고 답해 주세요' 정도로 한 문장만 답할 것."}
    if r.get("missing"):
        return {"ok": False, "missing": [LABEL.get(k, k) for k in r["missing"]],
                "note": "완성된 카드는 아니고, 받은 값을 채운 빈칸 입력 양식을 보여 줌(아직 저장 안 됨). 빠진 항목을 한 번에 한두 개만, "
                        "고를 수 있는 값이 있으면 보기와 함께 짧게 물어볼 것. 이미 받은 값은 다시 묻지 말 것. 양식 안내 문장은 서버가 붙인다."}
    return {"ok": False, "error": r.get("error") or "등록 양식을 만들지 못했습니다.", "note": "이 문장을 짧게 전하고 바꿀 값을 물어볼 것."}


def form_event(r: dict) -> dict:
    """v5.5 빠진 항목이 있을 때: 받은 값을 채운 빈칸 입력 양식(사용자가 양식에 적고 [입력]하거나 말로 답한다).
    반복 일정은 양식에 반복 칸이 없어 한 번짜리로 저장될 수 있으므로 양식을 내지 않는다(None: 말로만 묻는다)."""
    keys = r.get("missing") or []
    if not keys or "repeat_until" in keys or (r.get("partial") or {}).get("repeat"):
        return None
    f = dict(r.get("partial") or {})
    miss = [LABEL.get(k, k).split("(")[0] for k in keys]
    what = "투두 등록 양식" if f.get("type") == "todo" else "일정 등록 양식"
    return {"type": "entry", "entry": f, "form": True, "missing": miss, "summary": f"{what}(빠진 항목: {', '.join(miss)})"}


def summary(e: dict) -> str:
    if e["type"] == "todo":
        who = f" · {e['toName']}에게" if e.get("to") else ""
        return f"투두 등록: {e['title']}{who}"
    when = "종일" if e["allDay"] else f"{e['startTime']}~{e['endTime']}"
    rep = f" · {'평일 매일' if e.get('repeat') == 'daily' else '매주'} 반복 {len(e['dates'])}회(~{e['dates'][-1][5:].replace('-', '/')})" if e.get("dates") else ""
    return f"일정 등록: {e['start'][5:].replace('-', '/')} {when} {e['title']}{rep}"
