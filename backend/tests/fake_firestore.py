"""테스트용 Firestore 흉내(저장소가 쓰는 부분만): collections · collection().stream()/document() · batch().set/delete/commit.
실제 Firestore 처럼 배열 안의 배열은 거절한다(JSON 묶음 저장이 이를 피하는지 확인)."""


def _check(v):
    if isinstance(v, list):
        for x in v:
            if isinstance(x, list):
                raise ValueError("Firestore: nested arrays are not supported")
            _check(x)
    elif isinstance(v, dict):
        for x in v.values():
            _check(x)


class _Snap:
    def __init__(self, id, data):
        self.id, self._d = id, data

    def to_dict(self):
        return dict(self._d)


class _DocRef:
    def __init__(self, db, coll, id):
        self.db, self.coll, self.id = db, coll, id


class _Coll:
    def __init__(self, db, name):
        self.db, self.id = db, name

    def document(self, id):
        return _DocRef(self.db, self.id, id)

    def stream(self):
        return [_Snap(k, v) for k, v in self.db.store.get(self.id, {}).items()]


class _Batch:
    def __init__(self, db):
        self.db, self.ops = db, []

    def set(self, ref, data):
        _check(data)
        self.ops.append(("set", ref, data))

    def delete(self, ref):
        self.ops.append(("del", ref, None))

    def commit(self):
        self.db.commits += 1
        for op, ref, data in self.ops:
            c = self.db.store.setdefault(ref.coll, {})
            if op == "set":
                c[ref.id] = dict(data)
            else:
                c.pop(ref.id, None)


class FakeFirestore:
    def __init__(self):
        self.store, self.commits = {}, 0

    def collections(self):
        return [_Coll(self, n) for n, docs in self.store.items() if docs]

    def collection(self, name):
        return _Coll(self, name)

    def batch(self):
        return _Batch(self)
