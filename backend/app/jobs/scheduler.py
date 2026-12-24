"""서버 안 자동 실행: 기동 시 1회, 이후 24시간마다 연차 자동 부여와 직출·직퇴 자동 승인을 처리한다(둘 다 멱등).
- 켜기·끄기: 환경변수 AUTO_JOBS (기본 1). 테스트는 꺼 둔다.
- 여러 서버 인스턴스에서 돌리면 같은 처리가 중복 실행되지만 결과는 같다(부여는 키로 한 번만 만든다). 운영에서는 인스턴스 1개만 켜거나,
  외부 스케줄러(Cloud Scheduler, cron)가 `python -m app.jobs.run leave_accrual` 을 호출하고 서버 쪽은 끈다.
구현 시점: Phase 7(운영 준비), 환경 0에서 먼저 사용
"""
import threading
import traceback

from app.jobs import auto_settle
from app.services import leave_accrual_service

DAY_SECONDS = 24 * 60 * 60


def run_once(ctx) -> dict:
    """한 번 처리: 실패해도 다음 주기는 계속 돈다."""
    out = {}
    for name, fn in (("leave_accrual", leave_accrual_service.run_all), ("auto_settle", auto_settle.run_auto_settle_count)):
        try:
            out[name] = fn(ctx)
        except Exception:
            out[name] = "실패"
            traceback.print_exc()
    print(f"[auto-jobs] 연차 부여 {out.get('leave_accrual')}건 · 자동 승인 {out.get('auto_settle')}건", flush=True)
    return out


def start_tick(ctx, interval: int = 300) -> threading.Thread:
    """자동 출퇴근 알림 시점 확인(5분마다). 서버가 떠 있는 동안만 돈다 — 운영은 Cloud Scheduler 가 /jobs/auto-punch-tick 을 부른다(v4.43).
    같은 알림은 하루 한 번만 보내므로 둘이 함께 돌아도 중복되지 않는다."""
    from app.services import auto_punch_service, tax_service
    stop = threading.Event()

    def loop():
        while not stop.wait(interval):
            for fn in (auto_punch_service.tick, tax_service.tick):       # 홈택스 수집: 운영은 /jobs/hometax-tick 도 함께(동시에 불려도 한 번만 돈다)
                try:
                    fn(ctx)
                except Exception:
                    traceback.print_exc()

    t = threading.Thread(target=loop, name="workhub-auto-punch-tick", daemon=True)
    t.start()
    t.stop = stop.set
    return t


def start(ctx, interval: int = DAY_SECONDS) -> threading.Thread:
    stop = threading.Event()

    def loop():
        while not stop.is_set():
            run_once(ctx)
            stop.wait(interval)

    t = threading.Thread(target=loop, name="workhub-auto-jobs", daemon=True)
    t.start()
    t.stop = stop.set                     # 필요하면 t.stop() 으로 멈춤
    return t
