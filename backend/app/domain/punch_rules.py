"""의심 태그 5종, 현재 출근 상태, 직출·직퇴 자동 승인. 순수 함수(저장소·HTTP 의존 없음).
punch dict: id, kind, t(datetime), status, samples[{lat,lng,acc}x3], pos{lat,lng}, dist
출처: flagsOf/openOf/autoSettle 1063~1085행
구현 시점: Phase 2
"""
from app.domain.geo import hav

KINDS = ("in", "out", "field", "dirIn", "dirOut")
KIND_NAME = {"in": "출근", "out": "퇴근", "field": "외근", "dirIn": "직출근", "dirOut": "직퇴근"}


def flags_of(rad: float, pn: dict, prev: dict | None) -> list:
    f, sm = [], pn["samples"]
    if pn["kind"] != "field" and pn["dist"] > rad:
        f.append("반경 이탈")
    if max(x["acc"] for x in sm) > 100:
        f.append("정확도 불량")
    mx = 0.0
    for i in range(3):
        for j in range(i + 1, 3):
            mx = max(mx, hav(sm[i], sm[j]))
    if mx > 50:
        f.append("표본 편차")
    if all(x["lat"] == sm[0]["lat"] and x["lng"] == sm[0]["lng"] for x in sm) and sm[0]["acc"] <= 1:
        f.append("값 고정")
    if prev and pn.get("pos") and prev.get("pos"):
        dt = (pn["t"] - prev["t"]).total_seconds() / 3600
        d = hav(pn["pos"], prev["pos"])
        if dt > 0 and d > 5000 and d / 1000 / dt > 150:
            f.append("이동 이상")
    return f


def open_of(punches: list, t):
    """t 시점에 열려 있는(퇴근하지 않은) 출근 기록. 외근·반려 기록은 제외."""
    ps = sorted((p for p in punches if p["status"] != "반려" and p["kind"] != "field" and p["t"] <= t),
                key=lambda p: p["t"])
    last = ps[-1] if ps else None
    return last if last and last["kind"] in ("in", "dirIn") else None


def counted(p: dict) -> bool:
    """근무시간 계산에 넣는 기록: 반려(취소 포함) 제외, 관리자 확인 전의 퇴근 정정(fix) 제외."""
    return p["status"] != "반려" and not (p.get("fix") and p["status"] == "확인대기")


def fix_target(punches: list, now, today: str, ymd, days: int = 14):
    """퇴근 정정 대상: 오늘 이전 날짜의 마지막 출근 기록 중 (퇴근이 없거나) 퇴근이 다른 날로 넘어간(철야로 묶인) 것.
    → {"in": 출근, "next": 다음 기록(없으면 None)} 또는 None. 이미 정정 요청(대기·확정)이 있으면 None."""
    ps = sorted((p for p in punches if p["status"] != "반려" and p["kind"] != "field" and p["t"] <= now), key=lambda p: p["t"])
    ins = [i for i, p in enumerate(ps) if p["kind"] in ("in", "dirIn") and ymd(p["t"]) < today]
    if not ins:
        return None
    i = ins[-1]
    p = ps[i]
    if (now - p["t"]).days > days:
        return None
    nxt = ps[i + 1] if i + 1 < len(ps) else None
    if nxt is not None and (nxt.get("fix") or nxt["kind"] not in ("out", "dirOut") or ymd(nxt["t"]) == ymd(p["t"])):
        return None
    return {"in": p, "next": nxt}


def auto_settle_ids(punches: list) -> list:
    """확인 대기 중인 직출·직퇴 중 '다음 짝 기록'이 생긴 것의 id → 자동 승인 대상. 퇴근 정정(fix)은 관리자만 확정한다."""
    ps = sorted(punches, key=lambda p: p["t"])
    out = []
    for i, p in enumerate(ps):
        if p["status"] != "확인대기" or p.get("fix"):
            continue
        later = [q for q in ps[i + 1:] if q["status"] != "반려"]
        if p["kind"] == "dirIn":
            hit = next((q for q in later if q["kind"] in ("dirOut", "out")), None)
        else:
            hit = next((q for q in later if q["kind"] in ("in", "dirIn")), None)
        if hit:
            out.append(p["id"])
    return out
