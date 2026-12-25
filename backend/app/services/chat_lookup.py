"""my AI 읽기 도구 lookup_stock · lookup_pjt (v5.0 API 우선): 모델이 재고·PJT 질문에 서버 결과로 답하게 한다.
- 재고: 화면 [재고] 조회와 같은 서버 원장(stock_service). 회사 공용이라 로그인한 직원이면 볼 수 있다(GET /stock 과 같은 권한).
- PJT: 화면 [PJT] 조회와 같이 본인이 볼 수 있는 프로젝트만(project_service.list_mine → can_view). 예산·할일 숫자는 서버 계산값.
쓰기(입고·불출·등록·할일·발주)는 여기서 하지 않는다.
"""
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


def pjt(ctx, user, inp: dict, today: str) -> dict:
    q = _clip((inp or {}).get("q"), 40).replace(" ", "").lower()
    rows = P.list_mine(ctx, user)
    if q:
        rows = [r for r in rows if q in f"{r['code']}{r['name']}{r['client']}".replace(" ", "").lower()]
    live = {r["id"]: r for r in pjt_rows(ctx, user, today, 50)}      # 진행 중 + 투입된 PJT: 내 할일·승인 대기
    out = []
    for r in rows[:12]:
        x = live.get(r["id"]) or {}
        out.append({"code": r["code"], "name": _clip(r["name"]), "client": _clip(r["client"], 40), "closed": bool(r["closed"]),
                    "phase": r["phase"], "my_role": r["my_role"] or "", "budget_used_pct": r["pct"],
                    "budget_warn": bool(x.get("warn")), "my_open_tasks": x.get("my_tasks", 0), "my_late_tasks": x.get("late_tasks", 0),
                    "my_approvals_waiting": x.get("approvals", 0)})
    n_open = sum(1 for r in rows if not r["closed"])
    return {"count": len(rows), "open": n_open, "closed": len(rows) - n_open, "projects": out, "more": max(0, len(rows) - 12),
            "note": "" if rows else ("이름에 맞는 프로젝트가 없습니다." if q else "참여 중인 프로젝트가 없습니다. 새 프로젝트는 [PJT등록]에서 예산 결의로 시작합니다.")}
