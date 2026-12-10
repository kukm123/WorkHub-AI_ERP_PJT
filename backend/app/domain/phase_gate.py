"""
단계 템플릿, 단계 전환 점검(미완료 할일·입고 대기 발주·예산 80% 초과)과 조건부 승인(689~696, 1587~1601행).
구현 시점: Phase 5
"""
TPL = {"SI": ["착수", "설계", "개발", "테스트", "종료"], "APP": ["기획", "디자인", "개발", "QA", "출시"], "OPS": ["접수", "분석", "조치", "검수", "종료"]}
TPL_NAME = {"SI": "SI 구축", "APP": "앱 개발", "OPS": "유지보수"}
OPEN_ORDER = ("요청", "승인완료")


def init_phases(tpl: str, cur: int = 0) -> list:
    return [{"name": n, "status": "완료" if i < cur else "진행" if i == cur else "예정"} for i, n in enumerate(TPL[tpl])]


def current(phases: list) -> int:
    return next((i for i, p in enumerate(phases) if p["status"] == "진행"), -1)


def gate_items(tasks: list, orders: list, hot_rows: list) -> list:
    open_t = sum(1 for t in tasks if t["status"] != "done")
    open_o = sum(1 for o in orders if o["status"] in OPEN_ORDER)
    return [
        {"label": "미완료 할일", "n": open_t, "ok": open_t == 0},
        {"label": "입고 대기 발주", "n": open_o, "ok": open_o == 0},
        {"label": "예산 80% 초과 항목", "n": len(hot_rows), "ok": not hot_rows},
    ]


def advance(phases: list, idx: int) -> list:
    out = [dict(p) for p in phases]
    out[idx]["status"] = "완료"
    out[idx + 1]["status"] = "진행"
    return out


# ---------- 단계 방식: 정성형(단계 선택·전환) / 정량형(수치 실적 입력) ----------
STAGE_MIN, STAGE_MAX, STAGE_NAME_MAX = 2, 10, 20
STAGE_TYPE = {"qual": "정성형", "quant": "정량형"}


def stage_from_tpl(tpl: str) -> dict:
    """예전 결의서(tpl 만 있는 경우)를 정성형 단계로 바꾼다."""
    return {"type": "qual", "names": list(TPL.get(tpl, TPL["SI"]))}


def stage_errors(st: dict) -> list:
    if not isinstance(st, dict) or st.get("type") not in STAGE_TYPE:
        return ["단계 방식(정성형·정량형)을 고르세요."]
    if st["type"] == "qual":
        names = st.get("names")
        if not isinstance(names, list) or not (STAGE_MIN <= len(names) <= STAGE_MAX):
            return [f"정성형은 단계를 {STAGE_MIN}~{STAGE_MAX}개로 정하세요."]
        bad = [i + 1 for i, n in enumerate(names) if not isinstance(n, str) or not n.strip() or len(n.strip()) > STAGE_NAME_MAX]
        if bad:
            return [f"{bad[0]}단계 명칭을 입력하세요({STAGE_NAME_MAX}자 이내)."]
        return []
    e = []
    if not (st.get("metric") or "").strip() or len(st["metric"].strip()) > 30:
        e.append("정량형 지표명을 입력하세요(30자 이내, 예: 구축 진척률).")
    t = st.get("target")
    if not isinstance(t, (int, float)) or isinstance(t, bool) or not (0 < t <= 1e12):
        e.append("정량형 목표치는 0보다 큰 숫자로 입력하세요.")
    if len((st.get("unit") or "").strip()) > 10:
        e.append("단위는 10자까지 입력할 수 있습니다.")
    return e


def clean_stage(st: dict) -> dict:
    if st["type"] == "qual":
        return {"type": "qual", "names": [n.strip() for n in st["names"]]}
    t = st["target"]
    return {"type": "quant", "metric": st["metric"].strip(), "target": int(t) if float(t).is_integer() else float(t), "unit": (st.get("unit") or "").strip()}


def stage_label(st: dict) -> str:
    if st["type"] == "qual":
        return f"정성형 {len(st['names'])}단계 · {' → '.join(st['names'])}"
    return f"정량형 · {st['metric']} 목표 {fmt_num(st['target'])}{st.get('unit', '')}"


def fmt_num(v) -> str:
    v = float(v)
    return f"{int(v):,}" if v.is_integer() else f"{v:,.2f}".rstrip("0").rstrip(".")


def progress_pct(metric: dict) -> float:
    return round(min(100.0, metric.get("value", 0) / metric["target"] * 100), 1) if metric and metric.get("target") else 0.0
