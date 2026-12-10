"""직출·직퇴 확인 대기 자동 승인 배치: 짝이 되는 다음 기록이 생긴 대기 건을 '자동승인' 처리한다.
구현 시점: Phase 2
"""
from app.services.attendance_service import run_auto_settle


def run(ctx) -> str:
    return f"자동 승인 {run_auto_settle(ctx)}건"


def run_auto_settle_count(ctx) -> int:
    return run_auto_settle(ctx)
