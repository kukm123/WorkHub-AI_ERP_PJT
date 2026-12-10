"""감사 기록(추가 전용): 처리자·시각·작업·대상·비고. 모든 변경 서비스가 호출한다.
구현 시점: Phase 1
"""


def record(ctx, actor, what, target=None, note=""):
    return ctx.repo.add("audit", {
        "t": ctx.clock.now().isoformat(),
        "by": actor["name"] if actor else "시스템",
        "by_uid": actor["id"] if actor else None,
        "what": what,
        "target": target["name"] if target else "-",
        "target_uid": target["id"] if target else None,
        "note": note,
    }, prefix="a_")
