"""메모리 저장소(테스트·개발). 문서는 항상 복사본으로 주고받아 참조 공유를 막는다.
구현 시점: Phase 0
"""
import copy
import threading
import uuid
from contextlib import contextmanager

from app.errors import AppError
from app.repos.base import APPEND_ONLY, NO_DELETE, Repository


class MemoryRepository(Repository):
    # 저장하지 않는(임시) 컬렉션: 멱등키 응답 캐시. 파일 저장소가 이 때문에 파일을 다시 쓰지 않는다
    # (Live Server 같은 파일 감시 도구가 새로고침 루프를 일으키는 것을 막는다).
    EPHEMERAL = frozenset({"idempotency"})

    def __init__(self):
        self._data: dict = {}
        self._lock = threading.RLock()
        self._depth = 0
        self._dirty = False

    def _commit(self):
        """하위 구현(jsonfile)이 영속화하는 지점"""

    def _mutated(self, coll=None):
        if coll in self.EPHEMERAL:
            return
        self._dirty = True
        if self._depth == 0:
            self._flush()

    def _flush(self):
        if self._dirty:
            self._dirty = False
            self._commit()

    def get(self, coll, id):
        d = self._data.get(coll, {}).get(id)
        return copy.deepcopy(d) if d is not None else None

    def put(self, coll, id, doc):
        with self._lock:
            c = self._data.setdefault(coll, {})
            if coll in APPEND_ONLY and id in c:
                raise AppError(500, "append_only", f"{coll} 은(는) 수정할 수 없는 컬렉션입니다.")
            d = copy.deepcopy(doc)
            d["id"] = id
            c[id] = d
            self._mutated(coll)
            return copy.deepcopy(d)

    def add(self, coll, doc, prefix=""):
        return self.put(coll, prefix + uuid.uuid4().hex[:12], doc)

    def update(self, coll, id, fields):
        with self._lock:
            if coll in APPEND_ONLY:
                raise AppError(500, "append_only", f"{coll} 은(는) 수정할 수 없는 컬렉션입니다.")
            d = self._data.get(coll, {}).get(id)
            if d is None:
                raise AppError(404, "not_found", f"{coll}/{id} 없음")
            d.update(copy.deepcopy(fields))
            self._mutated(coll)
            return copy.deepcopy(d)

    def delete(self, coll, id):
        with self._lock:
            if coll in NO_DELETE:
                raise AppError(500, "no_delete", f"{coll} 은(는) 삭제할 수 없는 컬렉션입니다.")
            self._data.get(coll, {}).pop(id, None)
            self._mutated(coll)

    def find(self, coll, where=None, order_by=None, desc=False, between=None, limit=None):
        out = []
        for d in self._data.get(coll, {}).values():
            ok = True
            for k, v in (where or {}).items():
                dv = d.get(k)
                if isinstance(v, (list, tuple, set)):
                    if dv not in v:
                        ok = False
                        break
                elif dv != v:
                    ok = False
                    break
            if ok and between:
                f, lo, hi = between
                dv = d.get(f)
                if dv is None or (lo is not None and dv < lo) or (hi is not None and dv > hi):
                    ok = False
            if ok:
                out.append(d)
        if order_by:
            out.sort(key=lambda x: (x.get(order_by) is None, x.get(order_by)), reverse=desc)
        if limit:
            out = out[:limit]
        return copy.deepcopy(out)

    @contextmanager
    def atomic(self):
        with self._lock:
            outer = self._depth == 0
            snap = copy.deepcopy(self._data) if outer else None
            self._depth += 1
            try:
                yield
            except BaseException:
                self._depth -= 1
                if outer:
                    self._data = snap
                    self._dirty = False
                raise
            else:
                self._depth -= 1
                if outer:
                    self._flush()
