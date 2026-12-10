"""
Firestore 저장소 (DEPLOY_PROFILE=baas).

방식: 메모리 저장소를 작업본으로 쓰고, 커밋된 변경만 Firestore 에 묶음(batch)으로 기록하는 'write-through'.
- 기동 시 Firestore 의 모든 컬렉션을 읽어 메모리에 올린다. 이후 조회는 메모리에서 하므로 서비스·도메인 코드와
  저장소 계약(test_repo_contract)이 메모리·JSON 구현과 완전히 같다(조건·정렬·추가 전용·삭제 금지·원자 묶음 되돌리기).
- atomic() 묶음이 실패하면 메모리가 되돌아가고, Firestore 에는 커밋된 묶음만 기록된다.
- 문서는 {"j": "<JSON 문자열>"} 로 저장한다. Firestore 는 배열 안의 배열(결재 문서 표 등)을 저장하지 못하고
  키 이름 제약도 있어, 앱이 Firestore 쿼리를 쓰지 않는 이 방식에서는 JSON 묶음이 가장 안전하다.
- 전제: 서버 인스턴스 1개(Cloud Run max-instances=1). 인스턴스를 늘리려면 메모리 작업본 대신 Firestore 트랜잭션·쿼리로
  바꿔야 한다(개발 계획서 Phase 7 본 작업).
- 컬렉션 이름 앞에 FIRESTORE_PREFIX(선택)를 붙여 한 프로젝트를 여러 환경이 나눠 쓸 수 있다.
구현 시점: Phase 7(테스트 배포용 1차)
"""
import json

from app.repos.memory import MemoryRepository

BATCH = 400          # Firestore 한 묶음 최대 500건 — 여유를 둔다


class FirestoreRepository(MemoryRepository):
    def __init__(self, client, prefix: str = ""):
        super().__init__()
        self._client, self._prefix = client, prefix
        self._pending: set = set()
        self._load()

    # ---------- 적재 ----------
    def _load(self):
        for coll in self._client.collections():
            name = coll.id
            if self._prefix and not name.startswith(self._prefix):
                continue
            key = name[len(self._prefix):]
            docs = {}
            for d in coll.stream():
                raw = d.to_dict() or {}
                doc = json.loads(raw["j"]) if "j" in raw else raw
                doc["id"] = d.id
                docs[d.id] = doc
            if docs:
                self._data[key] = docs

    @property
    def is_empty(self) -> bool:
        return not self._data.get("users")

    # ---------- 변경 추적: put·update·delete 가 다룬 문서를 기억했다가 커밋 때 기록 ----------
    def _track(self, coll, id):
        if coll not in self.EPHEMERAL:
            self._pending.add((coll, id))

    def put(self, coll, id, doc):
        self._track(coll, id)
        return super().put(coll, id, doc)

    def update(self, coll, id, fields):
        self._track(coll, id)
        return super().update(coll, id, fields)

    def delete(self, coll, id):
        self._track(coll, id)
        return super().delete(coll, id)

    def _commit(self):
        """커밋 시점의 메모리 상태를 그대로 기록: 문서가 있으면 set, 없으면(삭제·되돌린 추가) delete."""
        if not self._pending:
            return
        items, self._pending = sorted(self._pending), set()
        for i in range(0, len(items), BATCH):
            batch = self._client.batch()
            for coll, id in items[i:i + BATCH]:
                ref = self._client.collection(self._prefix + coll).document(id)
                doc = self._data.get(coll, {}).get(id)
                if doc is None:
                    batch.delete(ref)
                else:
                    batch.set(ref, {"j": json.dumps({k: v for k, v in doc.items() if k != "id"}, ensure_ascii=False)})
            batch.commit()

