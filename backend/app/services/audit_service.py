"""감사 로그 조회(삭제 불가). 기록은 app.audit.record 가 담당.
구현 시점: Phase 1
"""


def recent(ctx, limit=100):
    return ctx.repo.find("audit", order_by="t", desc=True, limit=limit)
