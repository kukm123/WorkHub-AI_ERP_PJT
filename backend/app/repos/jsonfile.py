"""JSON 스냅샷 저장소: data/dev.json 에 저장, 서버 재시작 시 복원. (개발 전용)
구현 시점: Phase 0
"""
import json
import os
import time
from pathlib import Path

from app.repos.memory import MemoryRepository


class JsonFileRepository(MemoryRepository):
    def __init__(self, path: str):
        super().__init__()
        self.path = Path(path)
        if self.path.is_file():
            self._data = json.loads(self.path.read_text(encoding="utf-8"))

    @property
    def is_empty(self) -> bool:
        return not self._data.get("users")

    def _commit(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        data = {k: v for k, v in self._data.items() if k not in self.EPHEMERAL}
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        for i in range(10):   # Windows: 백신·탐색기가 잠깐 파일을 잡고 있으면 교체가 거부될 수 있어 재시도
            try:
                os.replace(tmp, self.path)
                return
            except PermissionError:
                if i == 9:
                    raise
                time.sleep(0.05 * (i + 1))
