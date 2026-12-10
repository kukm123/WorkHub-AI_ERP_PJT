"""연차·월차 자동 부여 배치: 오늘까지 발생한 부여를 모든 활성 직원에게 만든다(멱등). 조회·휴가 등록 때도 지연 생성되므로 보조 수단.
구현 시점: Phase 3
"""
from app.services.leave_accrual_service import run_all


def run(ctx) -> str:
    return f"연차 부여 {run_all(ctx)}건"
