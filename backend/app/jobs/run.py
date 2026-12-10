"""배치 CLI 진입점: python -m app.jobs.run <작업>
스케줄러 종류를 가정하지 않는다(수동 · Cloud Scheduler · cron 이 같은 명령을 호출).
작업: auto_settle (직출·직퇴 확인 대기 자동 승인)
구현 시점: Phase 0
"""
import sys

from app.config import load_settings
from app.main import build_context
from app.jobs import auto_settle, leave_accrual

JOBS = {"auto_settle": auto_settle.run, "leave_accrual": leave_accrual.run}


def main(argv=None):
    argv = argv if argv is not None else sys.argv[1:]
    if len(argv) != 1 or argv[0] not in JOBS:
        print("사용법: python -m app.jobs.run <" + "|".join(JOBS) + ">")
        return 2
    ctx = build_context(load_settings())
    print(JOBS[argv[0]](ctx))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
