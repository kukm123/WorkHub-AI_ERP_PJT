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
    doc_hit = None
    m = _DOC_NO.search(raw)
    if m:                                            # 'BR-2026-0401' 처럼 결재 문서번호로 물으면 그 결의로 열린 프로젝트
        no = m.group(1).upper()
        doc_hit = next((d for d in ctx.repo.find("approvals") if str(d.get("no", "")).upper() == no), None)
        pids = set()
        if doc_hit:
            pids = {doc_hit.get("pid")} | {p["id"] for p in ctx.repo.find("projects") if p.get("doc_id") == doc_hit["id"]}
        rows = [r for r in rows if r["id"] in pids]
    else:
        q = _key(raw)
        if q:
            rows = [r for r in rows if q in _key(f"{r['code']}{r.get('kind', '')}{r['name']}{r['client']}")]
    live = {r["id"]: r for r in pjt_rows(ctx, user, today, 50)}      # 진행 중 + 투입된 PJT: 내 할일·승인 대기
    detail = bool(raw) and len(rows) <= DETAIL_MAX or len(rows) == 1
    out = []
    for r in rows[:12]:
        x = live.get(r["id"]) or {}
        one = {"code": r["code"], "kind": r.get("kind", ""), "name": _clip(r["name"]), "client": _clip(r["client"], 40), "closed": bool(r["closed"]),
               "period": f"{r['period']['start']} ~ {r['period']['end']}", "phase": r["phase"], "my_role": r["my_role"] or "",
               "budget_used_pct": r["pct"], "budget_warn": bool(x.get("warn")), "my_open_tasks": x.get("my_tasks", 0),
               "my_late_tasks": x.get("late_tasks", 0), "my_approvals_waiting": x.get("approvals", 0)}
        if detail:
            one.update(_detail(ctx, P.get_project(ctx, r["id"])))
        out.append(one)
    n_open = sum(1 for r in rows if not r["closed"])
    note = ""
    if not rows:
        note = ((f"{m.group(1).upper()} 문서가 없거나, 그 문서로 열린 프로젝트를 볼 권한이 없습니다." if not doc_hit else f"{doc_hit['no']} 은(는) 아직 프로젝트가 열리지 않은 문서입니다(상태 {doc_hit['status']}).")
                if m else "이름에 맞는 프로젝트가 없습니다." if raw else "참여 중인 프로젝트가 없습니다. 새 프로젝트는 [PJT등록]에서 예산 결의로 시작합니다.")
    elif doc_hit:
        note = f"{doc_hit['no']}({doc_hit['title']}) 결의로 열린 프로젝트입니다."
    return {"count": len(rows), "open": n_open, "closed": len(rows) - n_open, "projects": out, "more": max(0, len(rows) - 12), "note": note,
            "money_format": "금액은 결과의 원 단위 글자(2,500,000원) 그대로 답한다. 만원으로 줄이지 않는다."}
