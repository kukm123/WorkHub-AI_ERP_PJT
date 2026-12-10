"""기본 통계(순수 함수, DB·HTTP 의존 없음).
- 합계·평균·중앙값·최솟값·최댓값
- 분산·표준편차: 표본 기준(n−1로 나눔). 자유도 = n−1
- 사분위: Q1·Q3는 선형 보간(엑셀 QUARTILE.INC와 같은 방식), 4분위범위 = Q3 − Q1
- 차이: 두 집단 평균의 차이(A − B)와 각 집단 요약
- 상관: 피어슨 상관계수 r, r², t값, 자유도 n−2. 상관은 인과가 아니다.
"""
import math


def _nums(xs) -> list:
    out = []
    for x in xs:
        try:
            f = float(x)
        except (TypeError, ValueError):
            continue
        if math.isfinite(f):
            out.append(f)
    return out


def quantile(sorted_vals: list, p: float) -> float:
    """정렬된 값에서 분위수 p(0~1)를 선형 보간으로 구한다."""
    n = len(sorted_vals)
    h = (n - 1) * p
    lo = math.floor(h)
    hi = min(lo + 1, n - 1)
    return sorted_vals[lo] + (h - lo) * (sorted_vals[hi] - sorted_vals[lo])


def describe(xs) -> dict:
    v = sorted(_nums(xs))
    n = len(v)
    if n == 0:
        return {"n": 0}
    mean = sum(v) / n
    q1, q3 = quantile(v, 0.25), quantile(v, 0.75)
    out = {"n": n, "sum": round(sum(v), 4), "mean": round(mean, 4), "median": round(quantile(v, 0.5), 4),
           "min": round(v[0], 4), "max": round(v[-1], 4), "q1": round(q1, 4), "q3": round(q3, 4),
           "iqr": round(q3 - q1, 4), "df": n - 1}
    if n > 1:
        var = sum((x - mean) ** 2 for x in v) / (n - 1)
        out["variance"] = round(var, 4)
        out["stdev"] = round(math.sqrt(var), 4)
    return out


def diff(a, b) -> dict:
    """두 집단의 평균 차이(A − B)와 각 집단 요약. 한쪽이 비면 차이는 없다(None)."""
    da, db = describe(a), describe(b)
    d = round(da["mean"] - db["mean"], 4) if da["n"] and db["n"] else None
    return {"a": da, "b": db, "diff": d}


def strength(r: float) -> str:
    x = abs(r)
    if x < 0.1:
        return "거의 없음"
    if x < 0.3:
        return "약함"
    if x < 0.5:
        return "보통"
    return "강함"


def pearson(pairs) -> dict:
    """(x, y) 쌍의 피어슨 상관계수. 표본 3개 미만이거나 변동이 없으면 r 을 내지 않는다."""
    xy = []
    for x, y in pairs:
        nums = _nums([x, y])
        if len(nums) == 2:                      # 두 값이 모두 숫자인 쌍만 쓴다
            xy.append((nums[0], nums[1]))
    n = len(xy)
    if n < 3:
        return {"n": n, "r": None, "note": "표본이 3개 미만이라 상관계수를 계산하지 않습니다."}
    mx = sum(p[0] for p in xy) / n
    my = sum(p[1] for p in xy) / n
    sxx = sum((p[0] - mx) ** 2 for p in xy)
    syy = sum((p[1] - my) ** 2 for p in xy)
    sxy = sum((p[0] - mx) * (p[1] - my) for p in xy)
    if sxx == 0 or syy == 0:
        return {"n": n, "r": None, "note": "한쪽 값이 모두 같아 상관계수를 계산할 수 없습니다."}
    r = max(-1.0, min(1.0, sxy / math.sqrt(sxx * syy)))
    t = r * math.sqrt((n - 2) / (1 - r * r)) if abs(r) < 1 else None
    return {"n": n, "r": round(r, 4), "r2": round(r * r, 4), "t": None if t is None else round(t, 3), "df": n - 2,
            "strength": strength(r), "direction": "양(+)" if r > 0 else "음(−)" if r < 0 else "없음",
            "note": "상관은 인과관계가 아닙니다."}
