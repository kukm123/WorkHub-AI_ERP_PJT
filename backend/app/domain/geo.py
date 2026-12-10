"""두 좌표 거리(하버사인, m), 3회 측정 중 정확도 최고값을 대표값으로 선택.
출처: dist/hav 304, 1028행
구현 시점: Phase 2
"""
import math


def hav(a: dict, b: dict) -> float:
    R = 6371000
    r = math.radians
    dl, dg = r(b["lat"] - a["lat"]), r(b["lng"] - a["lng"])
    x = math.sin(dl / 2) ** 2 + math.cos(r(a["lat"])) * math.cos(r(b["lat"])) * math.sin(dg / 2) ** 2
    return 2 * R * math.asin(math.sqrt(x))


def best_sample(samples: list) -> dict:
    return sorted(samples, key=lambda s: s["acc"])[0]


def nearest_within(items: list, pos: dict):
    """items 중 pos 가 반경(r) 안에 드는 가장 가까운 항목과 거리: (item, dist) 또는 None."""
    best = None
    for it in items:
        d = hav(pos, it)
        if d <= float(it["r"]) and (best is None or d < best[1]):
            best = (it, d)
    return best
