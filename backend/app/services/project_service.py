"""
프로젝트(PJT): 개설(예산 결의 승인 시), 조회, 투입 인력·M/M, 대화방(스레드·메시지·명령), 단계 게이트, @에이전트(읽기·제안).
- 볼 수 있는 사람: 투입 인력(roster) + 전사 관리자·소유자(읽기 전용 열람).
- 쓰기: 투입 인력만, 역할별 권한표(domain.perms) 기준. 완료된 프로젝트는 읽기 전용(409).
- 에이전트는 읽기·제안만 한다. 제안은 승인 권한자(PM)가 [승인]해야 실제로 등록된다.
구현 시점: Phase 5
"""
import re
from datetime import date

from app.audit import record
from app.domain import budget as B
from app.domain import phase_gate as G
from app.domain.dates import add_days, add_months
from app.domain.nlparse import parse_due
from app.domain.perms import GROUPS, LV, LV_NAME, SERVERS, default_perms, group_of, level, normalize
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable

GLOBAL = ("admin", "owner")
DOC_NOTICE = ("[외부 처리 안내] 텍스트(md) 변환은 사내 서버 안에서만 하고 파일 원문은 외부로 보내지 않습니다. 'AI 처리'를 켜면 변환된 텍스트 앞부분(최대 3만 자)이 "
              "외부 AI 서비스(설정 > AI·MCP 연결 > AI 연결)로 전송되어 300자 요약에 쓰입니다. 결과는 사내 서버에만 저장됩니다. "
              "개인정보·계약 원문 등 민감한 문서는 [AI 처리 안 함]을 고르세요.")
MSG_LIMIT = 400
HELP = [("/할일 @담당자 내용 ~12/20", "할일 등록(담당·마감은 선택)"), ("/발주", "발주서 양식 열기: 품목 선택·금액 입력·잔여 예산 확인 → PM 승인 시 예산 차감"),
        ("/스레드 이름", "서브 스레드 개설"), ("/단계", "단계 전환 제안(게이트 점검)"), ("@에이전트 질문", "할일·예산·결재 현황 조회, \"할일 등록\"·\"발주 올려줘\"는 제안 카드")]


# ---------- 공통 ----------
def now(ctx) -> str:
    return ctx.clock.now().isoformat()


def get_project(ctx, pid) -> dict:
    p = ctx.repo.get("projects", pid)
    if not p:
        raise not_found("프로젝트를 찾을 수 없습니다.")
    return p


def member(p, uid):
    return next((r for r in p["roster"] if r["uid"] == uid), None)


def role_of(p, uid):
    r = member(p, uid)
    return r["role"] if r else None


def lv(p, uid, srv) -> int:
    return 0 if p.get("closed") else level(p.get("perms"), role_of(p, uid), srv)


SUPER = "owner"


def is_super(user) -> bool:
    """수퍼관리자(소유자): 점검·검토를 혼자 할 수 있도록 모든 결재·확인·승인을 단독으로 처리한다(v4.67)."""
    return (user or {}).get("role") == SUPER


def acting_role(p, user):
    """이 PJT 에서 처리 권한으로 쓰는 역할. 소유자는 투입 여부와 관계없이 PM 권한(v4.67). 그 밖은 실제 투입 역할."""
    return "PM" if is_super(user) else role_of(p, user["id"])


def lv_user(p, user, srv) -> int:
    return 0 if p.get("closed") else level(p.get("perms"), acting_role(p, user), srv)


def can_view(p, user) -> bool:
    return bool(member(p, user["id"])) or user["role"] in GLOBAL


def guard_view(ctx, pid, user) -> dict:
    p = get_project(ctx, pid)
    if not can_view(p, user):
        raise forbidden("이 프로젝트의 투입 인력만 볼 수 있습니다.", "not_member")
    return p


def can_chat(p, user) -> bool:
    """대화 참여: 투입 인력 + 소유자·전사 관리자(투입되지 않아도 대화는 가능, 업무 처리는 불가). 완료 PJT 는 불가."""
    return not p.get("closed") and (bool(member(p, user["id"])) or user["role"] in GLOBAL)


def guard_write(ctx, pid, user, srv=None, need="read", what="이 작업", chat=False) -> dict:
    p = get_project(ctx, pid)
    if p.get("closed"):
        raise conflict("완료된 프로젝트는 읽기 전용입니다.", "project_closed")
    if chat and can_chat(p, user):
        return p
    if ctx.repo.find("approvals", where={"pid": pid, "kind": "close", "status": "결재 중"}, limit=1):
        raise conflict("완료 보고가 결재 중이라 업무 처리를 할 수 없습니다(대화는 가능). 반려·회수되면 다시 할 수 있습니다.", "closing")
    role = acting_role(p, user)
    if not role:
        raise forbidden("이 프로젝트의 투입 인력만 할 수 있습니다.", "not_member")
    if srv and level(p.get("perms"), role, srv) < LV[need]:
        raise forbidden(f"{what}은(는) {LV_NAME[need]} 권한이 필요합니다. (내 역할: {role})", "pjt_perm")
    return p


def title_of(p) -> str:
    """표시용 이름: '[구분] 프로젝트명'(v4.56). 구분이 없는 예전 PJT 는 이름만."""
    return f"[{p['kind']}] {p['name']}" if p.get("kind") else p["name"]


def target(p) -> dict:
    """감사 기록용 대상 표기."""
    return {"id": None, "name": f"{p['code']} {title_of(p)}"}


def names(ctx) -> dict:
    return {u["id"]: u["name"] for u in ctx.repo.find("users")}


def post(ctx, pid, th, who, kind, text="", card=None, level_="", ref=None):
    m = {"pid": pid, "th": th or "main", "who": who, "kind": kind, "text": text, "t": now(ctx)}
    if card:
        m["card"] = card
    if ref:
        m["ref"] = ref      # v4.81: 마일스톤(시스템 줄)이 속한 카드 — 화면은 그 카드 안 단계에 붙여 보여 준다
    if level_:
        m["level"] = level_
    return ctx.repo.add("pjt_msgs", m, prefix="pm_")


def sys(ctx, pid, text, th="main", warn=False, ref=None):
    return post(ctx, pid, th, "sys", "system", text, level_="warn" if warn else "", ref=ref)


def won(n) -> str:
    """금액 표기(v5.6): 원 단위 천 단위 쉼표(2,500,000원). 만원 줄임은 쓰지 않는다."""
    return f"{int(n):,}원"


def budget_rows(ctx, p) -> list:
    """항목별 배정·사용·잔여 + 결의서 배분 비율(pct)."""
    pct = B.pct_of(p["budget"])
    return [{**r, "share": pct[r["k"]]} for r in B.rows(p["budget"], ctx.repo.find("budget_ledger", where={"pid": p["id"]}))]


def purchases_of(ctx, p, orders=None) -> dict:
    return B.purchase_summary(p.get("purchases") or [], orders if orders is not None else ctx.repo.find("orders", where={"pid": p["id"]}))


def months_between(a: str, b: str) -> float:
    """a~b(양끝 포함) 개월 수. 달력 기준 꽉 찬 달 + 남은 날을 다음 달 일수로 나눈 비율(예: 11/27~5/26 = 6.0)."""
    if b < a:
        return 0.0
    n = 0
    while add_days(add_months(a, n + 1), -1) <= b:
        n += 1
    start = add_months(a, n)
    left = (date.fromisoformat(b) - date.fromisoformat(start)).days + 1
    span = (date.fromisoformat(add_months(start, 1)) - date.fromisoformat(start)).days
    return n + max(0, left) / span


def rank_of(ctx, uid) -> str:
    return ((ctx.repo.get("users", uid) or {}).get("hr") or {}).get("rank", "")


def monthly_of(ctx, uid, lab=None) -> dict:
    """현재 설정 기준 등급·기준 월 투입금(결의 상신 시점에 결의서·PJT에 고정 저장한다)."""
    from app.domain.labor import grade_of
    from app.services.settings_service import labor_cfg
    rank = rank_of(ctx, uid)
    g = grade_of(rank, lab or labor_cfg(ctx.repo))
    return {"rank": rank, "grade": g["name"], "monthly": g["monthly"], "unknown": g["unknown"]}


def next_code(ctx, year: str) -> str:
    pre = f"PJT-{year}-"
    n = max([int(x["code"][len(pre):]) for x in ctx.repo.find("projects") if x.get("code", "").startswith(pre)] or [0])
    return f"{pre}{n + 1:03d}"


def default_rate(role: str) -> float:
    """투입율 기본값: PM 50% · 구매 그룹 20% · 그 외 100%(등록 화면에서 바꿀 수 있다)."""
    return 0.5 if role == "PM" else 0.2 if group_of(role) == "구매" else 1.0


def stage_fields(st: dict) -> dict:
    """정성형: 단계 목록(첫 단계 진행) / 정량형: 단계 없이 지표·목표·실적."""
    if st["type"] == "qual":
        return {"stage_type": "qual", "tpl": "CUSTOM", "phases": [{"name": n, "status": "진행" if i == 0 else "예정"} for i, n in enumerate(st["names"])], "metric": None}
    return {"stage_type": "quant", "tpl": "QUANT", "phases": [], "metric": {"metric": st["metric"], "target": st["target"], "unit": st.get("unit", ""), "value": 0, "log": []}}


def stage_name(p) -> str:
    if p.get("stage_type") == "quant":
        return "정량형"
    return G.TPL_NAME.get(p.get("tpl"), "정성형") if p.get("tpl") in G.TPL_NAME else f"정성형 {len(p['phases'])}단계"


def phase_now(p) -> str:
    if p.get("stage_type") == "quant":
        m = p["metric"]
        return f"{m['metric']} {G.progress_pct(m):g}%"
    cur = G.current(p["phases"])
    return p["phases"][cur]["name"] if cur >= 0 else "완료"


# ---------- 개설(결재 승인 후속) ----------
def open_from_doc(ctx, doc: dict, actor) -> dict:
    f, today = doc["payload"], ctx.clock.today()
    start = f.get("start") or today
    end = add_days(add_months(start, f["months"]), -1)
    total = B.total_of(f)
    people = f["people"] if any(x["uid"] == doc["drafter"] for x in f["people"]) else [{"uid": doc["drafter"], "role": "PM"}] + f["people"]
    roster = []
    for x in people:
        base = {k: x[k] for k in ("grade", "monthly", "unknown", "rank") if k in x} or monthly_of(ctx, x["uid"])
        roster.append({"uid": x["uid"], "role": x["role"], "rate": x.get("rate") or default_rate(x["role"]), "from": start, "to": None, **base})
    purchases = [{"id": f"pp{i}", "item": x["item"].strip(), "qty": x["qty"], "price": x["price"], "cat": x.get("cat", "mat")}
                 for i, x in enumerate(f.get("purchases") or [], 1)]
    p = ctx.repo.add("projects", {
        "code": next_code(ctx, start[:4]), "kind": f.get("kind") or "", "name": f["name"], "client": f.get("client") or "(고객사 미정)",
        "period": {"start": start, "end": end}, **stage_fields(f.get("stage") or G.stage_from_tpl(f.get("tpl") or "SI")),
        "roster": roster, "budget": B.from_amounts(f["amounts"]) if f.get("amounts") else B.allocate(total, f["split"]),
        "work": f.get("work") or {"mode": "미지정", "site": "", "remote": None}, "needs": [],      # v5.7d 근무 형태·필요 인원
        "purchases": purchases, "perms": default_perms(), "warned": {},
        "threads": [{"id": "main", "name": "전체"}], "closed": False, "settle": None, "doc_id": doc["id"],
        "created_at": now(ctx), "agent_on": True,
    }, prefix="p_")
    sys(ctx, p["id"], f"예산 결의 {doc['no']} 승인 · 프로젝트 방 개설 · 투입 인력 {len(roster)}명 자동 초대 · 총 예산 {won(total)}")
    record(ctx, actor, "PJT 개설", target(p), f"{doc['no']} · 총 예산 {won(total)} · 인력 {len(roster)}명")
    return p


# ---------- 조회 ----------
def list_mine(ctx, user) -> list:
    out = []
    for p in ctx.repo.find("projects", order_by="created_at", desc=True):
        if not can_view(p, user):
            continue
        rows = budget_rows(ctx, p)
        A, Sp = sum(r["alloc"] for r in rows), sum(r["spent"] for r in rows)
        out.append({"id": p["id"], "code": p["code"], "kind": p.get("kind", ""), "name": p["name"], "client": p["client"], "period": p["period"],
                    "closed": p.get("closed", False), "my_role": acting_role(p, user), "phase": phase_now(p), "stage_type": p.get("stage_type", "qual"),
                    "pct": round(Sp / A * 100) if A else 0, "settle": p.get("settle")})
    return out


def roster_view(ctx, p) -> tuple[list, float]:
    """투입 인력 + M/M + 인건비(기준 월 투입금 × M/M). 기준 금액은 결의 때 고정된 값, 없으면(예전 데이터) 현재 설정."""
    from app.domain.labor import cost
    from app.services.settings_service import labor_cfg
    nm, tot, out, lab = names(ctx), 0.0, [], labor_cfg(ctx.repo)
    for r in p["roster"]:
        f, t = r.get("from") or p["period"]["start"], r.get("to") or p["period"]["end"]
        mm = r["rate"] * months_between(f, t)
        tot += mm
        base = {"grade": r["grade"], "monthly": r["monthly"], "unknown": r.get("unknown", False)} if r.get("monthly") is not None else monthly_of(ctx, r["uid"], lab)
        out.append({**r, **base, "name": nm.get(r["uid"], r["uid"]), "from": f, "to": t, "mm": round(mm, 2), "cost": cost(base["monthly"], mm),
                    "released": bool(r.get("to") and p.get("closed"))})
    return out, round(tot + 1e-9, 2)


def labor_summary(ctx, p, roster=None, rows=None) -> dict:
    roster = roster if roster is not None else roster_view(ctx, p)[0]
    rows = rows if rows is not None else budget_rows(ctx, p)
    lab = next((r for r in rows if r["k"] == "labor"), {"alloc": 0, "spent": 0})
    plan = sum(r["cost"] for r in roster)
    return {"plan": plan, "alloc": lab["alloc"], "spent": lab["spent"], "over": plan > lab["alloc"]}


def _docs_healed(ctx, pid):
    from app.services import pjt_docs        # 순환 import 회피: 멈춘 문서 처리는 다시 시도/실패로 정리(v4.71)
    return [pjt_docs.heal(ctx, f) for f in ctx.repo.find("pjt_files", where={"pid": pid}, order_by="t")]


def detail(ctx, pid, user) -> dict:
    p = guard_view(ctx, pid, user)
    rows = budget_rows(ctx, p)
    roster, mm = roster_view(ctx, p)
    me = acting_role(p, user)
    tasks = ctx.repo.find("tasks", where={"pid": pid}, order_by="t")
    orders = ctx.repo.find("orders", where={"pid": pid}, order_by="t")
    from app.services.pjt_chat import REACTS, flow
    every = flow(ctx.repo.find("pjt_msgs", where={"pid": pid}, order_by="t"))     # v5.7 답글은 원글 아래로(흐름에서 뺌)
    msgs = every[-MSG_LIMIT:]
    docs = [d for d in ctx.repo.find("approvals") if d.get("pid") == pid or d["id"] == p.get("doc_id")]
    perms, g = normalize(p.get("perms")), group_of(me)
    return {
        "project": {k: v for k, v in p.items() if k != "perms"}, "tpl_name": stage_name(p), "stage_type": p.get("stage_type", "qual"),
        "progress": G.progress_pct(p["metric"]) if p.get("metric") else None,
        "my_role": me, "super": is_super(user), "readonly": bool(p.get("closed")) or not me, "can_chat": can_chat(p, user),
        "closing": bool(ctx.repo.find("approvals", where={"pid": pid, "kind": "close", "status": "결재 중"}, limit=1)),
        "my_group": g, "perm_codes": {s: perms[g][s] if g else "none" for s in SERVERS},
        "perms": perms, "groups": list(GROUPS), "servers": SERVERS, "purchases": purchases_of(ctx, p, orders),
        "budget": rows, "total": {"alloc": sum(r["alloc"] for r in rows), "spent": sum(r["spent"] for r in rows)}, "cost": B.cost_split(rows),
        "roster": roster, "mm": mm, "labor": labor_summary(ctx, p, roster, rows), "tasks": tasks, "orders": orders,
        "gates": ctx.repo.find("gates", where={"pid": pid}, order_by="t"),
        "proposals": ctx.repo.find("proposals", where={"pid": pid}, order_by="t"),
        "pins": [m for m in every if m.get("pin") and not m.get("deleted")],
        "msgs": msgs, "msgs_older": max(0, len(every) - MSG_LIMIT), "names": names(ctx), "help": HELP, "reacts": REACTS,
        "people": [{"id": r["uid"], "name": names(ctx).get(r["uid"], r["uid"]), "role": r.get("role", "")} for r in p["roster"]],
        "files": [{k: f.get(k) for k in ("id", "th", "title", "name", "ext", "size", "by", "t", "status", "ai", "summary", "note", "md_chars", "truncated", "tries", "fail")}
                  for f in _docs_healed(ctx, pid)], "doc_notice": DOC_NOTICE,
        "docs": [{"id": d["id"], "no": d["no"], "kind": d["kind"], "title": d["title"], "status": d["status"]} for d in docs],
        **_staff_brief(ctx, p, user),
    }


def _staff_brief(ctx, p, user) -> dict:
    """v5.7d 우측 패널 요약: 근무 형태·필요 인원(부족 인원)·진행 중 모집 건 수. 자세한 것은 /projects/{pid}/staffing."""
    from app.services import staffing_service as SS
    w = SS.work_of(p)
    return {"work": w, "work_text": SS.work_text(w), "needs": SS.need_rows(p), "staff_manage": SS.can_manage(p, user) and not p.get("closed"),
            "recruit_open": sum(1 for r in ctx.repo.find("pjt_recruits", where={"pid": p["id"]}) if r["status"] != "마감")}


def older_msgs(ctx, pid, user, before: str, before_id: str = "", limit: int = MSG_LIMIT) -> dict:
    """v5.6b 최근 MSG_LIMIT 개보다 앞선 대화: before(시각)·before_id 보다 앞선 글을 최근 쪽부터 limit 개. more = 그보다 더 앞선 글이 있는지."""
    from app.services.pjt_chat import flow
    guard_view(ctx, pid, user)
    limit = max(1, min(int(limit or MSG_LIMIT), MSG_LIMIT))
    every = flow(ctx.repo.find("pjt_msgs", where={"pid": pid}, order_by="t"))
    cut = len(every)
    for i, m in enumerate(every):
        if m["t"] > before or (m["t"] == before and (not before_id or m["id"] == before_id)):
            cut = i
            break
    head = every[:cut]
    return {"msgs": head[-limit:], "more": len(head) > limit}


# ---------- 스레드·메시지 ----------
def add_thread(ctx, pid, user, name: str) -> dict:
    p = guard_write(ctx, pid, user)
    name = (name or "").strip()[:30]
    if not name:
        raise bad_request("스레드 이름을 입력하세요.")
    if any(t["name"] == name for t in p["threads"]):
        raise conflict("같은 이름의 스레드가 있습니다.")
    th = {"id": "t" + str(len(p["threads"])), "name": name, "by": user["id"]}
    ctx.repo.update("projects", pid, {"threads": p["threads"] + [th]})
    sys(ctx, pid, f"서브 스레드 '{name}' 개설 · 투입 인력 {len(p['roster'])}명만 참여할 수 있습니다", th["id"])
    return th


def _thread(p, th):
    return th if any(t["id"] == th for t in p["threads"]) else "main"


def send(ctx, pid, user, th: str, text: str) -> dict:
    """메시지 전송. '/'로 시작하면 명령, '@에이전트'로 시작하면 에이전트 호출.
    소유자·전사 관리자는 투입 인력이 아니어도 대화할 수 있다(명령·에이전트는 투입 인력 권한이 필요해 안내만 남는다)."""
    from app.services.pjt_chat import guard_open_thread
    p = guard_write(ctx, pid, user, chat=True)
    th, text = _thread(p, th), (text or "").strip()
    guard_open_thread(p, th)
    if not text:
        raise bad_request("내용을 입력하세요.")
    if len(text) > 2000:
        raise bad_request("메시지는 2000자까지 보낼 수 있습니다.")
    m = post(ctx, pid, th, user["id"], "text", text)
    if text.startswith("/"):
        _command(ctx, p, user, th, text)
    elif re.match(r"^@(에이전트|AI)(\s|$)", text, re.I):
        from app.services import pjt_agent
        pjt_agent.ask(ctx, p, user, th, re.sub(r"^@(에이전트|AI)\s*", "", text, flags=re.I))
    return m


def bot(ctx, pid, th, text):
    return post(ctx, pid, th, "bot", "text", text)


def _command(ctx, p, user, th, text):
    from app.errors import AppError
    from app.services import order_service, task_service
    cmd, _, arg = text.partition(" ")
    arg = arg.strip()
    try:
        if cmd == "/할일":
            am, dm = re.search(r"@(\S+)", arg), re.search(r"~\s*(\S+)", arg)
            title = re.sub(r"~\s*\S+", "", re.sub(r"@\S+", "", arg)).strip()
            if not title:
                return bot(ctx, p["id"], th, "사용법: /할일 @담당자 내용 ~12/20")
            asg = None
            if am:
                asg = match_member(ctx, p, am.group(1))
                if not asg:
                    return bot(ctx, p["id"], th, f"'{am.group(1)}' 님은 이 PJT의 투입 인력이 아닙니다. 투입 인력만 지정할 수 있습니다.")
            due = None
            if dm:
                due = parse_due(dm.group(1), ctx.clock.today())
                if not due:
                    return bot(ctx, p["id"], th, f"마감일 형식을 읽지 못했습니다: {dm.group(1)} (예: ~12/20, ~내일)")
            task_service.create(ctx, p["id"], user, {"title": title, "asg": asg, "due": due, "th": th})
        elif cmd == "/발주":
            tk = arg.split()
            nums = []
            while tk and re.fullmatch(r"[\d,]+", tk[-1]) and len(nums) < 2:
                nums.insert(0, int(tk.pop().replace(",", "")))
            item = " ".join(tk)
            if not item or not nums:
                return bot(ctx, p["id"], th, "사용법: /발주 개발 서버 2 6500000 (품목 수량 단가)")
            order_service.create(ctx, p["id"], user, {"item": item, "qty": nums[0] if len(nums) == 2 else 1, "price": nums[-1], "th": th})
        elif cmd == "/스레드":
            if not arg:
                return bot(ctx, p["id"], th, "사용법: /스레드 인프라 기술 논의")
            add_thread(ctx, p["id"], user, arg)
        elif cmd == "/단계":
            propose_gate(ctx, p["id"], user, th)
        else:
            bot(ctx, p["id"], th, "명령어: " + " · ".join(c for c, _ in HELP))
    except AppError as e:       # 명령 실패는 방에 안내로 남긴다(요청 자체는 성공)
        bot(ctx, p["id"], th, e.message)


def match_member(ctx, p, key: str):
    nm = names(ctx)
    for r in p["roster"]:
        n = nm.get(r["uid"], "")
        if n and (n.startswith(key) or key.startswith(n)):
            return r["uid"]
    return None


# ---------- 단계 게이트 ----------
def gate_view(ctx, p) -> list:
    return G.gate_items(ctx.repo.find("tasks", where={"pid": p["id"]}), ctx.repo.find("orders", where={"pid": p["id"]}), B.hot(budget_rows(ctx, p)))


def propose_gate(ctx, pid, user, th="main") -> dict:
    p = guard_write(ctx, pid, user, "pjt", "propose", "단계 전환 제안")
    if p.get("stage_type") == "quant":
        raise unprocessable("정량형 프로젝트는 단계 전환 대신 실적(수치)을 입력합니다.", "quant_project")
    i = G.current(p["phases"])
    if i < 0 or i >= len(p["phases"]) - 1:
        raise unprocessable("마지막 단계입니다. PJT완료 탭에서 프로젝트를 종료하세요.", "last_phase")
    if any(g["status"] == "대기" for g in ctx.repo.find("gates", where={"pid": pid})):
        raise conflict("이미 승인 대기 중인 단계 전환 제안이 있습니다.")
    th = _thread(p, th)
    g = ctx.repo.add("gates", {"pid": pid, "th": th, "idx": i, "status": "대기", "by": user["id"], "t": now(ctx),
                               "from": p["phases"][i]["name"], "to": p["phases"][i + 1]["name"], "items": gate_view(ctx, p)}, prefix="g_")
    post(ctx, pid, th, "bot", "card", card={"type": "gate", "id": g["id"]})
    return g


def decide_gate(ctx, gid, user, ok: bool) -> dict:
    g = ctx.repo.get("gates", gid)
    if not g:
        raise not_found()
    p = guard_write(ctx, g["pid"], user, "pjt", "approve", "단계 전환 승인")
    if g["status"] != "대기":
        raise conflict("이미 처리된 제안입니다.")
    if G.current(p["phases"]) != g["idx"]:
        raise conflict("단계가 이미 바뀌었습니다. 다시 제안하세요.")
    items = gate_view(ctx, p)
    if ok:
        unmet = [x["label"] for x in items if not x["ok"]]
        ctx.repo.update("projects", p["id"], {"phases": G.advance(p["phases"], g["idx"])})
        g = ctx.repo.update("gates", gid, {"status": "승인", "items": items, "decided_by": user["id"], "decided_at": now(ctx), "carry": unmet})
        sys(ctx, p["id"], f"단계 전환 · {g['from']} 완료 → {g['to']} 시작" + (f" (조건부 승인 · 이월: {', '.join(unmet)})" if unmet else ""), g["th"], ref={"type": "gate", "id": gid})
        record(ctx, user, "PJT 단계 전환", target(p), f"{g['from']} → {g['to']}" + (" · 조건부" if unmet else ""))
    else:
        g = ctx.repo.update("gates", gid, {"status": "보완", "items": items, "decided_by": user["id"], "decided_at": now(ctx)})
        sys(ctx, p["id"], "단계 전환 보완 요청 · 미충족 항목을 정리해 다시 제안하세요", g["th"], True, ref={"type": "gate", "id": gid})
    return g


# ---------- 권한표 조정(PM) ----------
def set_perm(ctx, pid, user, role: str, srv: str, val: str) -> dict:
    p = guard_write(ctx, pid, user)
    if acting_role(p, user) != "PM":
        raise forbidden("권한표는 PM만 바꿀 수 있습니다.")
    if role not in GROUPS or srv not in SERVERS or val not in LV:
        raise bad_request("권한 그룹·영역·수준을 확인하세요.")
    if role == "PM":
        raise unprocessable("PM 권한은 바꿀 수 없습니다.")
    perms = normalize(p.get("perms"))
    old = perms[role][srv]
    perms[role][srv] = val
    ctx.repo.update("projects", pid, {"perms": perms})
    record(ctx, user, "PJT 권한 변경", target(p), f"{role} · {SERVERS[srv]} : {LV_NAME[old]} → {LV_NAME[val]}")
    sys(ctx, pid, f"권한 변경 · {role} {SERVERS[srv]} {LV_NAME[old]} → {LV_NAME[val]}")
    return perms


# ---------- 정량형 실적 입력 ----------
def set_progress(ctx, pid, user, value, note: str = "") -> dict:
    """정량형 현재 실적(누적값)을 입력한다. pjt 제안 이상(PM·PL·구성원). 기록은 프로젝트에 남고 방에 시스템 메시지."""
    p = guard_write(ctx, pid, user, "pjt", "propose", "실적 입력")
    if p.get("stage_type") != "quant":
        raise unprocessable("정성형 프로젝트는 단계 전환으로 진행합니다.", "qual_project")
    if not isinstance(value, (int, float)) or isinstance(value, bool) or value < 0 or value > p["metric"]["target"] * 10:
        raise bad_request("실적은 0 이상, 목표의 10배 이하 숫자로 입력하세요.")
    m = dict(p["metric"])
    old = m.get("value", 0)
    m["value"] = int(value) if float(value).is_integer() else float(value)
    m["log"] = (m.get("log") or []) + [{"from": old, "to": m["value"], "note": (note or "").strip()[:100], "by": user["id"], "t": now(ctx)}]
    ctx.repo.update("projects", pid, {"metric": m})
    u = m.get("unit", "")
    sys(ctx, pid, f"실적 입력 · {m['metric']} {G.fmt_num(old)}{u} → {G.fmt_num(m['value'])}{u} (목표 {G.fmt_num(m['target'])}{u}, {G.progress_pct(m):g}%)" + (f" · {m['log'][-1]['note']}" if m["log"][-1]["note"] else ""))
    record(ctx, user, "PJT 실적 입력", target(p), f"{m['metric']} {old} → {m['value']} / {m['target']}{u}")
    return m
