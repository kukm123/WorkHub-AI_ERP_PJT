"""메모리 저장소(테스트·개발). 문서는 항상 복사본으로 주고받아 참조 공유를 막는다.
구현 시점: Phase 0
"""
import copy
import threading
from contextlib import contextmanager

from app.errors import AppError
from app.repos import doc_id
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

    # ---------- 문서 번호(v4.84): '<이메일>_<문서유형>_<YYMMDD>_<####>' — repos/doc_id.py ----------
    clock = None            # main.build_context 가 앱 시계를 넣는다(개발 시계 날짜로 번호를 매기도록)

    def _email_of(self, uid):
        u = self._data.get("users", {}).get(uid) if isinstance(uid, str) else None
        return u.get("email") if u else None

    def owner_email(self, doc) -> str:
        """기록 주인의 이메일: 문서의 uid(·by_uid·by·asg) → 요청한 로그인 사용자 → 'system'."""
        for f in doc_id.OWNER_FIELDS:
            e = self._email_of((doc or {}).get(f))
            if e:
                return doc_id.clean_email(e)
        return doc_id.clean_email(self._email_of(doc_id.actor_uid.get()))

    def new_id(self, coll, email=None, doc=None) -> str:
        """다음 문서 번호. email 을 주지 않으면 doc 의 주인(owner_email)으로 정한다."""
        pre = f"{doc_id.clean_email(email) if email else self.owner_email(doc)}_{doc_id.doc_type(coll)}_{doc_id.day_part(self.clock)}_"
        with self._lock:
            seq = self.__dict__.setdefault("_seq", {})
            n = seq.get((coll, pre))
            if n is None:                       # 처음 쓰는 접두어: 이미 있는 번호 중 가장 큰 값부터
                n = 0
                for k in self._data.get(coll, {}):
                    if k.startswith(pre) and k[len(pre):].isdigit():
                        n = max(n, int(k[len(pre):]))
            n += 1
            while f"{pre}{n:04d}" in self._data.get(coll, {}):
                n += 1
            seq[(coll, pre)] = n
            return f"{pre}{n:04d}"

    def add(self, coll, doc, prefix=""):
        """새 문서를 번호를 매겨 저장. prefix 는 예전 호출 호환용(쓰지 않음)."""
        with self._lock:
            return self.put(coll, self.new_id(coll, doc=doc), doc)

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
