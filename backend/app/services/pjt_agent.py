"""
PJT 방 @에이전트(호출형): 부를 때만 응답한다. 읽기(할일·예산·결재 현황)는 바로 요약하고,
쓰기(할일 등록·발주)는 '제안 카드'만 만든다. 제안은 승인 권한자(PM)가 [승인]해야 실제로 등록된다.
권한은 호출한 사람의 PJT 역할 기준(권한표). 지금은 규칙 기반이며(외부 모델 호출 없음), Phase 6 에서 복합 질의만 Haiku 로 보낸다.
출처: intentsOf/liveResult/draftOf/askAgent/approveProp 465~560행
구현 시점: Phase 5
"""
import re

from app.domain import budget as B
from app.domain.nlparse import parse_due
from app.domain.perms import LV, SERVERS, level
from app.errors import conflict, not_found
from app.services import project_service as P

ST = {"todo": "할일", "doing": "진행중", "done": "완료"}


def intents(q: str) -> tuple[list, str | None, str | None]:
    reads = []
    if re.search(r"할일|태스크|작업|진행|칸반|진척|단계|전체 현황", q):
        reads.append("pjt")
    if re.search(r"예산|소진|잔여|비용|발주|구매", q):
        reads.append("budget")
    if re.search(r"결재|결의|전자결재|상신", q):
        reads.append("approval")
    write = None
    if re.search(r"(할일|태스크|작업).*(등록|추가|만들|올려)", q):
        write = "task"
    elif re.search(r"발주.*(등록|올려|요청|해줘)|(등록|올려).*발주", q):
        write = "order"
    wsrv = {"task": "pjt", "order": "budget"}.get(write)
    return [r for r in reads if r != wsrv], write, wsrv


def _read(ctx, p, srv) -> dict:
    if srv == "pjt":
        tasks = ctx.repo.find("tasks", where={"pid": p["id"]})
        c = {k: sum(1 for t in tasks if t["status"] == k) for k in ST}
        now_ = P.phase_now(p)
        nm = P.names(ctx)
        return {"title": "할일·단계 현황", "lines": [f"할일 {c['todo']} · 진행중 {c['doing']} · 완료 {c['done']}" + f" · {'진척' if p.get('stage_type') == 'quant' else '현재 단계'} {now_}"],
                "rows": [[t["title"], f"{ST[t['status']]} · {nm.get(t.get('asg'), '미지정')}" + (f" · 마감 {t['due'][5:]}" if t.get("due") else "")] for t in tasks if t["status"] != "done"][:5],
                "tool": "pjt.list_tasks"}
    if srv == "budget":
        rows = P.budget_rows(ctx, p)
        A, Sp = sum(r["alloc"] for r in rows), sum(r["spent"] for r in rows)
        req = sum(1 for o in ctx.repo.find("orders", where={"pid": p["id"]}) if o["status"] == "요청")
        hot = B.hot(rows)
        cs = B.cost_split(rows)
        return {"title": "예산 소진 현황", "lines": [f"총 {round(Sp / A * 100) if A else 0}% 소진 ({P.won(Sp)} / {P.won(A)}) · 발주 요청 {req}건",
                                                 f"총비용 {P.won(cs['total'])}(내부 인건비 {P.won(cs['labor'])} 포함) · 실제 집행 비용 {P.won(cs['cash'])}(제경비 포함) 중 {P.won(cs['cash_spent'])} 집행"],
                "rows": [[r["name"], f"{r['pct']:.0f}% · 잔여 {P.won(r['left'])}"] for r in rows],
                "note": f"80% 초과: {', '.join(r['name'] for r in hot)}" if hot else "", "tool": "budget.get_budget_status"}
    docs = [d for d in ctx.repo.find("approvals") if d.get("pid") == p["id"] or d["id"] == p.get("doc_id")]
    return {"title": "이 프로젝트 결재 문서", "lines": [f"문서 {len(docs)}건"], "rows": [[f"{d['no']} {d['title']}", d["status"]] for d in docs][:5],
            "tool": "approval.get_approval_status"}


def _draft(ctx, p, kind, q):
    if kind == "task":
        nm = P.names(ctx)
        who = next((r["uid"] for r in p["roster"] if nm.get(r["uid"]) and nm[r["uid"]] in q), None)
        dm = re.search(r"~?\s*(\d{1,2}/\d{1,2}|내일|모레)", q)
        title = re.sub(r"@\S+", "", q)
        title = re.sub(r"~?\s*\d{1,2}/\d{1,2}|내일|모레", "", title)
        if who:
            title = title.replace(nm[who], "")
        title = re.sub(r"(할일|태스크|작업)\S*\s*(을|를)?\s*(등록|추가|만들|올려)\S*", "", title)
        title = re.sub(r"\s*(에게|한테|로|으로|을|를)(\s|$)", " ", title)
        title = re.sub(r"\s+", " ", title).strip()
        if not title:
            return None, "할일 내용을 함께 알려주세요. 예: @에이전트 로그 정리 할일 등록해줘 ~12/10"
        due = parse_due(dm.group(1), ctx.clock.today()) if dm else None
        return {"title": title[:80], "asg": who, "due": due}, None
    pm = re.search(r"([\d,]{4,})\s*원?", q)
    qm = re.search(r"(\d+)\s*(대|개|EA|세트)", q, re.I)
    item = re.sub(r"[\d,]+\s*(대|개|EA|세트|원)?", "", q, flags=re.I)
    item = re.sub(r"발주|등록|올려줘|올려|요청|해줘|주세요", "", item)
    item = re.sub(r"\s+", " ", item).strip()
    if not item or not pm:
        return None, "품목과 단가를 알려주세요. 예: @에이전트 개발 서버 2대 6500000원 발주 올려줘"
    return {"item": item[:60], "qty": int(qm.group(1)) if qm else 1, "price": int(pm.group(1).replace(",", "")), "cat": "mat"}, None


def ask(ctx, p, user, th, q: str):
    pid, role = p["id"], P.acting_role(p, user)
    say = lambda text: P.post(ctx, pid, th, "ai", "text", text)
    if p.get("agent_on") is False:
        return say("이 PJT의 에이전트가 꺼져 있습니다.")
    if not role:
        return say("에이전트는 이 프로젝트의 투입 인력만 쓸 수 있습니다(역할 권한 기준). 대화는 그대로 참여할 수 있습니다.")
    mine = " · ".join(n for s, n in SERVERS.items() if level(p["perms"], role, s) > 0) or "없음"
    if not q:
        return say("질문을 함께 입력하세요. 예: @에이전트 예산 소진 현황 알려줘")
    reads, write, wsrv = intents(q)
    if not reads and not write:
        return say(f"이 PJT에서 내 역할({role})로 쓸 수 있는 영역: {mine}. 할일 현황, 예산, 결재 현황을 물어보거나 \"할일 등록\", \"발주 올려줘\"처럼 요청하세요.")
    blocked = [s for s in reads if level(p["perms"], role, s) < LV["read"]]
    if wsrv and level(p["perms"], role, wsrv) < LV["propose"]:
        blocked.append(wsrv)
    if blocked:
        say(f"권한 차단 · 내 역할({role})로는 {', '.join(SERVERS[s] for s in blocked)} 영역을 쓸 수 없습니다.")
    results = [_read(ctx, p, s) for s in reads if s not in blocked]
    prop = None
    if write and wsrv not in blocked:
        payload, need = _draft(ctx, p, write, q)
        if need:
            say(need)
        else:
            title = payload["title"] if write == "task" else f"{payload['item']} {payload['qty']}개"
            prop = ctx.repo.add("proposals", {"pid": pid, "th": th, "kind": write, "payload": payload, "title": title,
                                              "status": "대기", "by": user["id"], "t": P.now(ctx)}, prefix="pr_")
    if results or prop:
        P.post(ctx, pid, th, "ai", "card", card={"type": "agent", "role": role, "results": results, "prop": prop["id"] if prop else None})


def decide(ctx, prid, user, ok: bool) -> dict:
    from app.services import order_service, task_service
    pr = ctx.repo.get("proposals", prid)
    if not pr:
        raise not_found("제안을 찾을 수 없습니다.")
    need = "pjt" if pr["kind"] == "task" else "budget"
    p = P.guard_write(ctx, pr["pid"], user, need, "approve", "제안 승인")
    if pr["status"] != "대기":
        raise conflict("이미 처리된 제안입니다.")
    if not ok:
        P.sys(ctx, p["id"], f"제안 반려 · {pr['title']}", pr["th"], ref={"type": "prop", "id": prid})
        return ctx.repo.update("proposals", prid, {"status": "반려", "decided_by": user["id"]})
    with ctx.repo.atomic():
        if pr["kind"] == "task":
            t = task_service.create(ctx, p["id"], user, {**pr["payload"], "th": pr["th"]}, by_proposal=True)
            P.sys(ctx, p["id"], f"제안 승인 · 할일 등록 · {t['title']}", pr["th"], ref={"type": "prop", "id": prid})
            return ctx.repo.update("proposals", prid, {"status": "실행됨", "ref": "할일 등록됨", "decided_by": user["id"]})
        o = order_service.create(ctx, p["id"], user, {**pr["payload"], "th": pr["th"]}, by_proposal=True)
        order_service.approve(ctx, o["id"], user)       # 잔여 부족이면 예외 → 전체 되돌림(제안은 대기로 남음)
        return ctx.repo.update("proposals", prid, {"status": "실행됨", "ref": "발주 등록·승인됨", "decided_by": user["id"]})
