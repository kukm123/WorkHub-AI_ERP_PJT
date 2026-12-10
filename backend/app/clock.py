"""서버 시각 Clock. 운영은 실제 시각, 개발·테스트는 고정/가상 시각 주입.
클라이언트가 보낸 시각은 어떤 기록에도 사용하지 않는다. (Asia/Seoul = 고정 오프셋 +09:00)
구현 시점: Phase 0
"""
from datetime import datetime

from app.domain.dates import KST


class Clock:
    def __init__(self, fixed=None):
        self._fixed = None
        self.set(fixed)

    def set(self, value):
        if value in (None, ""):
            self._fixed = None
            return
        dt = value if isinstance(value, datetime) else datetime.fromisoformat(value)
        self._fixed = dt.replace(tzinfo=KST) if dt.tzinfo is None else dt.astimezone(KST)

    @property
    def is_fixed(self) -> bool:
        return self._fixed is not None

    def now(self) -> datetime:
        return self._fixed or datetime.now(KST)

    def today(self) -> str:
        return self.now().strftime("%Y-%m-%d")
