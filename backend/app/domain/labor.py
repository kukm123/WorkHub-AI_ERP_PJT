"""
PJT 인건비 산정: 직급 등급별 '기준 월 투입금' × 투입율 × 투입 개월(= M/M).
기본값: 임원급 1,000만원 · 차·부장 800만원 · 대리·과장 500만원 · 사원 350만원(설정 > 관리 > PJT 인건비 기준에서 소유자가 변경).
직급 글자가 어느 등급에도 없으면 '미분류'로 표시하고 기본 등급(사원) 금액을 쓴다.
구현 시점: Phase 5
"""
DEFAULT = {
    "grades": [
        {"key": "exec", "name": "임원급", "monthly": 10_000_000, "ranks": ["대표", "사장", "부사장", "전무", "상무", "이사", "임원"]},
        {"key": "senior", "name": "차·부장", "monthly": 8_000_000, "ranks": ["부장", "차장", "본부장", "팀장"]},
        {"key": "mid", "name": "대리·과장", "monthly": 5_000_000, "ranks": ["과장", "대리"]},
        {"key": "staff", "name": "사원", "monthly": 3_500_000, "ranks": ["사원", "주임", "인턴"]},
    ],
    "fallback": "staff",
}
MONTHLY_MAX = 1_000_000_000


def grade_of(rank: str | None, cfg: dict) -> dict:
    """직급 → 등급. 못 찾으면 기본 등급에 unknown=True."""
    r = (rank or "").strip()
    for g in cfg["grades"]:
        if r and r in g["ranks"]:
            return {**g, "unknown": False}
    fb = next((g for g in cfg["grades"] if g["key"] == cfg.get("fallback")), cfg["grades"][-1])
    return {**fb, "unknown": True}


def cost(monthly: int, mm: float) -> int:
    """인건비 = 기준 월 투입금 × M/M(투입율 × 개월). 원 단위 반올림."""
    return int(round(monthly * mm))


def validate(f: dict) -> dict:
    """설정 저장값 검증: 등급 4개의 금액(0~10억)과 직급 목록(중복 불가)."""
    grades = f.get("grades")
    if not isinstance(grades, list) or {g.get("key") for g in grades} != {g["key"] for g in DEFAULT["grades"]}:
        raise ValueError("등급 구성이 올바르지 않습니다.")
    seen, out = set(), []
    base = {g["key"]: g for g in DEFAULT["grades"]}
    for g in grades:
        m = g.get("monthly")
        if not isinstance(m, int) or not (0 <= m <= MONTHLY_MAX):
            raise ValueError(f"{base[g['key']]['name']}: 기준 월 투입금은 0 이상 정수(원)입니다.")
        ranks = [str(x).strip() for x in g.get("ranks", []) if str(x).strip()]
        dup = [r for r in ranks if r in seen]
        if dup:
            raise ValueError(f"직급 '{dup[0]}'이(가) 두 등급에 들어 있습니다.")
        seen.update(ranks)
        out.append({"key": g["key"], "name": base[g["key"]]["name"], "monthly": m, "ranks": ranks})
    order = [g["key"] for g in DEFAULT["grades"]]
    return {"grades": sorted(out, key=lambda g: order.index(g["key"])), "fallback": "staff"}
