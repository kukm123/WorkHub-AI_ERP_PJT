"""
완료 조건 4항목, 산출물 2건 확인, 강제 완료 사유(5자 이상) 검증(955~963행).
구현 시점: Phase 5
"""
from app.domain.phase_gate import OPEN_ORDER

DELIVERABLES = ("결과보고서 제출 확인", "인수인계서 제출 확인")
FORCE_MIN = 5


def checks(phases: list, tasks: list, orders: list, proposals: list, metric: dict | None = None, gates: list = ()) -> list:
    """정성형: 종료 직전 단계까지 완료 / 정량형: 실적이 목표 이상."""
    open_t = sum(1 for t in tasks if t["status"] != "done")
    open_o = sum(1 for o in orders if o["status"] in OPEN_ORDER)
    open_p = sum(1 for p in proposals if p["status"] == "대기") + sum(1 for g in gates if g["status"] == "대기")
    if metric:
        from app.domain.phase_gate import fmt_num
        v, t = metric.get("value", 0), metric["target"]
        first = {"label": f"정량 목표 달성({metric['metric']})", "ok": v >= t, "detail": f"{fmt_num(v)} / {fmt_num(t)}{metric.get('unit', '')}"}
    else:
        ph_ok = all(p["status"] == "완료" for p in phases[:-1])
        cur = next((p["name"] for p in phases if p["status"] == "진행"), "-")
        first = {"label": "종료 직전 단계까지 모두 완료", "ok": ph_ok, "detail": "충족" if ph_ok else f"현재 {cur} 단계"}
    return [
        first,
        {"label": "미완료 할일 0건", "ok": open_t == 0, "detail": f"{open_t}건"},
        {"label": "입고 대기 발주 0건", "ok": open_o == 0, "detail": f"{open_o}건"},
        {"label": "승인 대기 제안·단계 전환 0건", "ok": open_p == 0, "detail": f"{open_p}건"},
    ]


def ready_errors(chk: list, deliv: list, force: str) -> list:
    e = []
    if len(deliv or []) != len(DELIVERABLES) or not all(deliv):
        e.append("산출물(결과보고서·인수인계서) 제출을 모두 확인하세요.")
    if not all(c["ok"] for c in chk) and len((force or "").strip()) < FORCE_MIN:
        e.append(f"완료 조건이 충족되지 않았습니다. 강제 완료 사유를 {FORCE_MIN}자 이상 입력하세요.")
    return e
