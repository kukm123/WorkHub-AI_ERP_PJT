"""my AI 읽기 도구 lookup_stock · lookup_pjt (v5.0 API 우선): 모델이 재고·PJT 질문에 서버 결과로 답하게 한다.
- 재고: 화면 [재고] 조회와 같은 서버 원장(stock_service). 회사 공용이라 로그인한 직원이면 볼 수 있다(GET /stock 과 같은 권한).
- PJT: 화면 [PJT] 조회와 같이 본인이 볼 수 있는 프로젝트만(project_service.list_mine → can_view). 예산·할일 숫자는 서버 계산값.
쓰기(입고·불출·등록·할일·발주)는 여기서 하지 않는다.
"""
import re

from app.domain import budget as B
from app.errors import AppError
from app.services import project_service as P
from app.services import stock_service as ST
from app.services.briefing import pjt_rows

MAX_ROWS = 20


def _clip(s, n=60) -> str:
    return str(s or "").strip()[:n]


def stock(ctx, inp: dict) -> dict:
    q = _clip((inp or {}).get("q"), 80)
    if q:
        try:
            r = ST.lookup(ctx, q)
        except AppError as e:                       # 잘못된 바코드 등은 안내 문장으로
            return {"error": e.message}
        pick = lambda x: {k: x[k] for k in ("name", "qty", "unit", "low", "safety")}
        return {"q": q, "item": pick(r["item"]) if r.get("item") else None, "similar": [pick(s) for s in r.get("similar") or []],
                "note": "" if r.get("item") or r.get("similar") else "같거나 비슷한 품목이 없습니다. 바코드로 먼저 등록해야 합니다."}
    rows = ST.list_items(ctx)
    return {"count": len(rows), "low": sum(1 for r in rows if r["low"]),
            "items": [{k: r[k] for k in ("name", "qty", "unit", "low")} for r in rows[:MAX_ROWS]],
            "more": max(0, len(rows) - MAX_ROWS),
            "note": "" if rows else "등록된 재고가 없습니다. 재고 버튼의 [등록]에서 바코드로 먼저 넣어야 합니다."}


DETAIL_MAX = 3          # 이름·코드·문서번호로 좁혀진 프로젝트는 수행 창과 같은 상세(단계·투입 인력·발주·결재 문서·항목별 예산)를 준다
_DOC_NO = re.compile(r"(?<![A-Za-z0-9])((?:BR|CR)-\d{4}-\d{3,5})(?!\d)", re.I)      # 결재 문서번호(예산 결의 BR · 완료 보고 CR). PJT-2026-001 은 프로젝트 코드
_Q_DROP = re.compile(r"프로젝트|pjt|현황|상태|보여\S*|알려\S*|[\[\]()\s]", re.I)


def _key(s) -> str:
    return _Q_DROP.sub("", str(s or "")).lower()


# v5.7c 이름이 아닌 말(예산 잔액·투입 인력·리스트·조사)은 프로젝트 이름 찾기에서 뺀다: '예산 잔액은?'은 전체에서 찾는다
_ASK_WORDS = re.compile(r"예산|잔액|잔여|남은\s*돈|소진\S*|집행\S*|비용|얼마\S*|투입\s*인력|인력|투입율|발주\S*|단계|진척\S*|결재\s*문서|문서|"
                        r"목록|리스트|보자|자세히|전체|진행\s*중인?|진행되는|참여\s*중인?|내|우리|어때|어떻게\s*돼\S*|몇|뭐\S*|있어\S*|줘|주세요|좀|"
                        r"할\s*일|할일|태스크|현장|기준")
_PJT_CODE = re.compile(r"PJT-\d{4}-\d{3,}", re.I)


def _name_part(raw: str) -> str:
    s = _ASK_WORDS.sub(" ", raw or "")
    s = re.sub(r"(?<=\S)(은|는|이|가|의|을|를|에|도)(?=\s|$|[?!.,])", "", s)
    return _key(re.sub(r"[?？!.,]", " ", s))


def _won(n) -> str:
    return f"{int(n or 0):,}원"


def _detail(ctx, p) -> dict:
    """수행 창 오른쪽 정보와 같은 값(v5.6). 금액은 원 단위 쉼표 글자로 준다."""
    rows = P.budget_rows(ctx, p)
    roster, mm = P.roster_view(ctx, p)
    orders = ctx.repo.find("orders", where={"pid": p["id"]})
    docs = [d for d in ctx.repo.find("approvals") if d.get("pid") == p["id"] or d["id"] == p.get("doc_id")]
    cs = B.cost_split(rows)
    by = {}
    for o in orders:
        by[o["status"]] = by.get(o["status"], 0) + 1
    tasks = ctx.repo.find("tasks", where={"pid": p["id"]})
    phases = [{"name": x["name"], "status": x.get("status", "")} for x in p.get("phases") or []]
    return {
        "phases": phases,
        "people": [{"name": r["name"], "role": r["role"], "rate": f"{round(r['rate'] * 100)}%", "mm": B.mm_text(r["mm"]),
                    "monthly": _won(r["monthly"]), "labor_cost": _won(r["cost"]), "period": f"{r['from']} ~ {r['to']}"} for r in roster],
        "mm_total": B.mm_text(mm),
        "orders": {"count": len(orders), "by_status": by, "items": [f"{o['item']} {o['qty']}개 {_won(o['amount'])} · {o['status']}" for o in orders[-5:]]},
        "tasks": {"count": len(tasks), "todo": sum(t["status"] == "todo" for t in tasks), "doing": sum(t["status"] == "doing" for t in tasks),
                  "done": sum(t["status"] == "done" for t in tasks)},
        "docs": [{"no": d["no"], "kind": "예산 결의" if d["kind"] == "reg" else "완료 보고", "title": d["title"], "status": d["status"]} for d in docs],
        "budget_items": [{"name": r["name"], "alloc": _won(r["alloc"]), "spent": _won(r["spent"]), "left": _won(r["left"]), "used_pct": r["pct"]} for r in rows],
        "cost": {"total_cost": _won(cs["total"]), "internal_labor": _won(cs["labor"]), "cash_cost": _won(cs["cash"]),
                 "cash_spent": _won(cs["cash_spent"]), "ledger_spent": _won(cs["spent"]),
                 "note": "총비용 = 결의 총액(내부 인건비·제경비 포함). 실제 집행 비용 = 총비용 − 내부 인건비(외주비·재료/장비비·기타비용·제경비 포함). "
                         "cash_spent 는 지금까지 원장에 잡힌 사용(발주 승인 등) 중 인건비를 뺀 금액."},
    }


def pjt(ctx, user, inp: dict, today: str) -> dict:
    raw = _clip((inp or {}).get("q"), 60)
    rows = P.list_mine(ctx, user)
    missed = ""
    doc_hit = None
    m = _DOC_NO.search(raw)
    if m:                                            # 'BR-2026-0401' 처럼 결재 문서번호로 물으면 그 결의로 열린 프로젝트
        no = m.group(1).upper()
        doc_hit = next((d for d in ctx.repo.find("approvals") if str(d.get("no", "")).upper() == no), None)
        pids = set()
        if doc_hit:
            pids = {doc_hit.get("pid")} | {p["id"] for p in ctx.repo.find("projects") if p.get("doc_id") == doc_hit["id"]}
        rows = [r for r in rows if r["id"] in pids]
    elif _PJT_CODE.search(raw):                       # v5.7c 프로젝트 코드가 있으면 그 코드로
        code = _PJT_CODE.search(raw).group(0).upper()
        rows = [r for r in rows if str(r["code"]).upper() == code]
    else:
        q = _key(raw)
        hit = [r for r in rows if q in _key(f"{r['code']}{r.get('kind', '')}{r['name']}{r['client']}")] if q else rows
        if q and not hit:                             # 문장째 넘어온 경우: 이름이 아닌 말을 빼고 다시
            q = _name_part(raw)
            hit = [r for r in rows if q in _key(f"{r['code']}{r.get('kind', '')}{r['name']}{r['client']}")] if q else rows
            if not hit:                               # 남은 말이 이름이 아니면(예: '썼어') 전체에서
                missed, hit = q, rows
            if not q or missed:
                raw = ""
        rows = hit
    live = {r["id"]: r for r in pjt_rows(ctx, user, today, 50)}      # 진행 중 + 투입된 PJT: 내 할일·승인 대기
    detail = bool(raw) and len(rows) <= DETAIL_MAX or len(rows) == 1
    open_rows = [r for r in rows if not r["closed"]]
    only = open_rows[0]["id"] if not raw and len(open_rows) == 1 and len(rows) > 1 else None     # v5.7c 진행 중이 하나면 다시 묻지 않고 그 프로젝트로
    out = []
    for r in rows[:12]:
        x = live.get(r["id"]) or {}
        one = {"code": r["code"], "kind": r.get("kind", ""), "name": _clip(r["name"]), "client": _clip(r["client"], 40), "closed": bool(r["closed"]),
               "period": f"{r['period']['start']} ~ {r['period']['end']}", "phase": r["phase"], "my_role": r["my_role"] or "",
               "budget_used_pct": r["pct"], "budget_warn": bool(x.get("warn")), "my_open_tasks": x.get("my_tasks", 0),
               "my_late_tasks": x.get("late_tasks", 0), "my_approvals_waiting": x.get("approvals", 0)}
        if detail or r["id"] == only:
            one.update(_detail(ctx, P.get_project(ctx, r["id"])))
        out.append(one)
    n_open = sum(1 for r in rows if not r["closed"])
    note = ""
    if not rows:
        note = ((f"{m.group(1).upper()} 문서가 없거나, 그 문서로 열린 프로젝트를 볼 권한이 없습니다." if not doc_hit else f"{doc_hit['no']} 은(는) 아직 프로젝트가 열리지 않은 문서입니다(상태 {doc_hit['status']}).")
                if m else "이름에 맞는 프로젝트가 없습니다." if raw else "참여 중인 프로젝트가 없습니다. 새 프로젝트는 [PJT등록]에서 예산 결의로 시작합니다.")
    elif doc_hit:
        note = f"{doc_hit['no']}({doc_hit['title']}) 결의로 열린 프로젝트입니다."
    elif only:
        note = (f"진행 중인 프로젝트는 {open_rows[0]['code']} {open_rows[0]['name']} 하나입니다. 어떤 프로젝트인지 다시 묻지 말고 이 프로젝트(budget_items 등 상세)로 답할 것. "
                "목록을 보여 줄 때는 '1. 코드 이름 · …'처럼 번호를 붙인다.")
    elif len(rows) > 1:
        note = "여러 프로젝트다. 목록은 '1. 코드 이름 · …'처럼 번호를 붙이고, 특정 프로젝트 값(예산 잔액 등)을 물었으면 몇 번인지 묻는다(사용자가 '2번'·이름으로 고르면 그 프로젝트로 답한다)."
    return {"count": len(rows), "open": n_open, "closed": len(rows) - n_open, "projects": out, "only": bool(only), "more": max(0, len(rows) - 12), "note": note,
            "money_format": "금액은 결과의 원 단위 글자(2,500,000원) 그대로 답한다. 만원으로 줄이지 않는다."}


# ---------- v5.7b 프로젝트 대화 스레드(읽기 전용) ----------
# 스레드 = PJT수행 대화방의 '# 전체'와 서브 스레드(/스레드 이름), 그리고 글에 달린 답글 스레드. 할 일(칸반)과 다르다.
THREAD_MSGS = 10                     # 지정한 스레드의 최근 글 기본 개수
THREAD_MSGS_MAX = 30
REPLIES_MAX = 5
_STOP = re.compile(r"프로젝트|pjt|스레드|쓰레드|채널|대화방|대화|목록|리스트|내용|현황|상태|최근|무슨|어떤|뭐\S*|있었\S*|있는\S*|"
                   r"보여\S*|알려\S*|조회\S*|열어\S*|요약\S*|정리\S*|해야\S*|할\s*거|연결\S*|올려\S*|남겨\S*|진행\S*|현재|지금|내가|나의|내|"
                   r"참여\S*|답글|에서|에는|에|의|은|는|이|가|을|를|도|좀|줘|주세요|[\[\]()#?!.,'\"\s]", re.I)
_CARD = {"order": "발주서", "task": "할일", "gate": "단계 전환", "file": "문서", "agent": "에이전트 제안"}


def _nk(s) -> str:
    """이름 비교용: 공백·괄호·# 를 빼고 소문자."""
    return re.sub(r"[\s\[\]()#·]", "", str(s or "")).lower()


def _visible_or_denied(ctx, user, raw):
    """문장(또는 q)에 이름·코드가 든 프로젝트 → (볼 수 있는 것, 이름은 맞지만 볼 수 없는 것 수)."""
    k, mine = _nk(raw), {r["id"]: r for r in P.list_mine(ctx, user)}
    m = _DOC_NO.search(raw or "")
    if m:
        no = m.group(1).upper()
        doc = next((d for d in ctx.repo.find("approvals") if str(d.get("no", "")).upper() == no), None)
        pids = ({doc.get("pid")} | {p["id"] for p in ctx.repo.find("projects") if p.get("doc_id") == doc["id"]}) if doc else set()
        every = [p for p in ctx.repo.find("projects") if p["id"] in pids]
    else:
        q = _STOP.sub("", raw or "").lower()
        def hit(p):
            nk, code = _nk(p["name"]), str(p.get("code") or "").lower()
            return (code and code in k) or (len(nk) >= 2 and nk in k) or (len(q) >= 2 and (q in nk or q in code))
        every = [p for p in ctx.repo.find("projects") if hit(p)]
    seen = [mine[p["id"]] for p in every if p["id"] in mine]
    return seen, len(every) - len(seen)


def _thread_pick(p, raw, name):
    """스레드 이름(또는 문장에 든 이름) → 스레드. '전체'는 '#전체'·'전체 스레드'처럼 말할 때만."""
    want = _nk(name)
    k = _nk(raw)
    for t in sorted(p["threads"], key=lambda x: -len(x["name"])):
        nk = _nk(t["name"])
        if want and (want == nk or (len(want) >= 2 and (want in nk or nk in want))):
            return t
        if not want and t["id"] != "main" and len(nk) >= 2 and nk in k:
            return t
    if want in ("전체", "main", "메인") or re.search(r"#\s*전체|전체\s*(스레드|대화방|채널)", raw or ""):
        return next(t for t in p["threads"] if t["id"] == "main")
    return None


def _line(m, nm) -> dict:
    if m.get("deleted"):
        text = "삭제된 메시지입니다"
    elif m.get("kind") == "card":
        text = f"[{_CARD.get((m.get('card') or {}).get('type'), '카드')}]"
    else:
        text = _clip(m.get("text"), 300)
    return {"who": nm.get(m["who"], "워크 허브" if m["who"] == "bot" else "에이전트" if m["who"] == "ai" else m["who"]), "t": str(m["t"])[:16].replace("T", " "), "text": text}


def _card_title(ctx, m) -> str:
    c = m.get("card") or {}
    if c.get("type") == "order":
        o = ctx.repo.get("orders", c.get("id")) or {}
        return f"발주서 · {o.get('item', '')} {_won(o.get('amount'))} · {o.get('status', '')}"
    if c.get("type") == "task":
        t = ctx.repo.get("tasks", c.get("id")) or {}
        return f"할일 · {t.get('title', '')} · {({'todo': '할일', 'doing': '진행중', 'done': '완료'}).get(t.get('status'), '')}"
    if c.get("type") == "file":
        f = ctx.repo.get("pjt_files", c.get("id")) or {}
        return f"문서 · {f.get('title') or f.get('name') or ''}"
    return _CARD.get(c.get("type"), "카드")


def _threads_of(ctx, user, p, msgs, nm) -> list:
    out = []
    for t in p["threads"]:
        ms = [m for m in msgs if m["th"] == t["id"] and m.get("kind") in ("text", "card")]
        out.append({"name": "# " + t["name"], "topic": t.get("topic") or "", "archived": bool(t.get("archived")),
                    "made_by": nm.get(t.get("by"), "") if t.get("by") else ("방 개설" if t["id"] == "main" else ""),
                    "posts": len([m for m in ms if not m.get("re")]), "replies": len([m for m in ms if m.get("re")]),
                    "last": str(ms[-1]["t"])[:16].replace("T", " ") if ms else "", "i_wrote": any(m["who"] == user["id"] for m in ms)})
    return out


def pjt_threads(ctx, user, inp: dict, today: str) -> dict:
    """프로젝트 대화 스레드 조회(읽기 전용). q: 프로젝트(이름·코드·문서번호, 비우면 진행 중인 내 프로젝트) · thread: 스레드 이름(비우면 목록)
    · mine: 내가 쓰거나 답글을 단 답글 스레드 · n: 최근 글 개수. 권한은 PJT 조회와 같다(투입 인력·소유자·전사 관리자)."""
    from app.services.pjt_chat import flow
    inp = inp or {}
    raw = _clip(inp.get("q"), 80)
    th_name = _clip(inp.get("thread"), 40)
    n = max(1, min(int(inp.get("n") or THREAD_MSGS), THREAD_MSGS_MAX))
    nm = P.names(ctx)
    named = False
    if raw:
        rows, denied = _visible_or_denied(ctx, user, raw)
        named = bool(rows)
        if not rows and not denied:                   # '발주파트 스레드에 무슨 대화…'처럼 프로젝트 이름이 없으면 내 프로젝트에서 스레드 이름으로
            rows = P.list_mine(ctx, user)
    else:
        rows, denied = P.list_mine(ctx, user), 0
    if not rows:
        if denied:
            return {"count": 0, "projects": [], "note": "그 프로젝트를 볼 권한이 없습니다. 프로젝트 대화 스레드는 투입 인력과 소유자·전사 관리자만 볼 수 있습니다."}
        return {"count": 0, "projects": [], "note": "이름에 맞는 프로젝트가 없습니다." if raw else "참여 중인 프로젝트가 없습니다."}
    if not named:
        rows = [r for r in rows if not r["closed"]] or rows           # 프로젝트를 말하지 않으면 진행 중인 내 프로젝트
    projs = [P.get_project(ctx, r["id"]) for r in rows[:8]]
    out, picked = [], None
    for p in projs:
        every = ctx.repo.find("pjt_msgs", where={"pid": p["id"]}, order_by="t")
        one = {"code": p["code"], "name": p["name"], "closed": bool(p.get("closed")), "threads": _threads_of(ctx, user, p, every, nm)}
        if inp.get("mine"):
            roots = [m for m in flow(every) if not m.get("re") and m.get("nre") and (m["who"] == user["id"] or user["id"] in (m.get("re_who") or []))]
            one["my_reply_threads"] = [{**_line(m, nm), "thread": "# " + next((t["name"] for t in p["threads"] if t["id"] == m["th"]), "전체"),
                                        "replies": m.get("nre", 0), "last_reply": str(m.get("re_t") or "")[:16].replace("T", " ")}
                                       for m in sorted(roots, key=lambda x: x.get("re_t") or "", reverse=True)[:10]]
        t = _thread_pick(p, raw if not th_name else "", th_name) if (th_name or raw) else None
        if t and not picked:
            picked = t
            fl = [m for m in flow(every) if m["th"] == t["id"] and m.get("kind") in ("text", "card")]
            reps = {}
            for m in every:
                if m.get("re"):
                    reps.setdefault(m["re"], []).append(m)
            msgs = []
            for m in fl[-n:]:
                x = _line(m, nm)
                if m.get("kind") == "card":
                    x["text"] = "[" + _card_title(ctx, m) + "]"
                if m.get("re") and m.get("also"):
                    x["note"] = "답글(# 스레드에도 보냄)"
                if m.get("nre") and not m.get("re"):
                    rs = reps.get(m["id"], [])
                    x["replies"] = [_line(r, nm) for r in rs[-REPLIES_MAX:]]
                    if len(rs) > REPLIES_MAX:
                        x["more_replies"] = len(rs) - REPLIES_MAX
                msgs.append(x)
            tasks = [x for x in ctx.repo.find("tasks", where={"pid": p["id"]}) if (x.get("th") or "main") == t["id"]]
            one["thread"] = {"name": "# " + t["name"], "topic": t.get("topic") or "", "archived": bool(t.get("archived")),
                             "messages": msgs, "more": max(0, len(fl) - n),
                             "tasks": [{"title": x["title"], "status": {"todo": "할일", "doing": "진행중", "done": "완료"}.get(x["status"], x["status"]),
                                        "who": nm.get(x.get("asg"), "미지정"), "due": x.get("due") or ""} for x in tasks],
                             "note": "글이 없습니다." if not msgs else ""}
        out.append(one)
    if picked and not named:
        out = [o for o in out if "thread" in o]       # 스레드 이름으로 찾았으면 그 프로젝트만
    note = f"'{th_name}' 스레드를 찾지 못했습니다. 스레드 목록에서 골라 주세요." if th_name and not picked else ""
    return {"count": len(out) if picked and not named else len(rows), "projects": out, "more": max(0, len(rows) - 8), "note": note,
            "meaning": "스레드는 PJT수행 대화방의 '# 전체'와 서브 스레드, 글의 답글 스레드다. 할 일(칸반)과 다르다. 할 일 건수로 스레드를 대신하지 말 것.",
            "write": "그 스레드에 글을 올리려면 사용자가 올릴 내용을 분명히 말했을 때만 propose_action(kind=pjt_post, query=프로젝트, thread=스레드 이름, text=올릴 글)로 확인 카드를 띄운다. "
                     "사용자가 [올리기]를 누르거나 '네'라고 답해야 올라간다. 할 일 탭으로 등록하라고 안내하지 말 것."}
