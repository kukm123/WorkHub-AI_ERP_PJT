"""모든 저장소 구현이 같은 계약을 만족하는지 검증(Phase 7·9에서 Firestore·PostgreSQL 구현도 이 파일에 추가)."""
import pytest

from app.errors import AppError
from app.repos.jsonfile import JsonFileRepository
from app.repos.firestore import FirestoreRepository
from app.repos.memory import MemoryRepository
from fake_firestore import FakeFirestore


@pytest.fixture(params=["memory", "json", "firestore"])
def repo(request, tmp_path):
    if request.param == "firestore":
        return FirestoreRepository(FakeFirestore())
    return MemoryRepository() if request.param == "memory" else JsonFileRepository(str(tmp_path / "db.json"))


def test_put_get_returns_copies(repo):
    repo.put("c", "a", {"v": [1]})
    got = repo.get("c", "a")
    got["v"].append(2)
    assert repo.get("c", "a") == {"v": [1], "id": "a"}


def test_add_generates_prefixed_id(repo):
    d = repo.add("c", {"x": 1}, prefix="p_")
    assert d["id"].startswith("p_") and repo.get("c", d["id"])["x"] == 1


def test_find_where_between_order_limit(repo):
    for i, (u, d) in enumerate([("a", "2026-01-03"), ("a", "2026-01-01"), ("b", "2026-01-02"), ("a", "2026-01-05")]):
        repo.put("c", f"i{i}", {"uid": u, "d": d})
    assert [x["d"] for x in repo.find("c", {"uid": "a"}, order_by="d")] == ["2026-01-01", "2026-01-03", "2026-01-05"]
    assert [x["d"] for x in repo.find("c", {"uid": "a"}, order_by="d", desc=True, limit=1)] == ["2026-01-05"]
    assert len(repo.find("c", between=("d", "2026-01-02", "2026-01-03"))) == 2
    assert len(repo.find("c", {"uid": ["a", "b"]})) == 4
    assert repo.find("nothing") == []


def test_update_and_delete(repo):
    repo.put("c", "a", {"v": 1, "w": 1})
    assert repo.update("c", "a", {"v": 2})["w"] == 1
    repo.delete("c", "a")
    assert repo.get("c", "a") is None
    with pytest.raises(AppError):
        repo.update("c", "a", {"v": 3})


@pytest.mark.parametrize("coll", ["audit", "comp_ledger", "payroll_items", "punch_flags", "work_logs"])
def test_append_only_collections(repo, coll):
    repo.put(coll, "a", {"v": 1})
    with pytest.raises(AppError):
        repo.update(coll, "a", {"v": 2})
    with pytest.raises(AppError):
        repo.put(coll, "a", {"v": 3})
    with pytest.raises(AppError):
        repo.delete(coll, "a")
    assert repo.get(coll, "a")["v"] == 1


@pytest.mark.parametrize("coll", ["punches", "users", "weeks"])
def test_no_delete_collections(repo, coll):
    repo.put(coll, "a", {"v": 1})
    with pytest.raises(AppError):
        repo.delete(coll, "a")


def test_atomic_rolls_back_on_error(repo):
    repo.put("c", "a", {"v": 1})
    with pytest.raises(RuntimeError):
        with repo.atomic():
            repo.put("c", "a", {"v": 2})
            repo.put("c", "b", {"v": 3})
            raise RuntimeError("boom")
    assert repo.get("c", "a")["v"] == 1 and repo.get("c", "b") is None


def test_atomic_nested_commits_once(repo):
    with repo.atomic():
        repo.put("c", "a", {"v": 1})
        with repo.atomic():
            repo.put("c", "b", {"v": 2})
    assert repo.get("c", "a") and repo.get("c", "b")


def test_json_persists_across_restart(tmp_path):
    p = str(tmp_path / "db.json")
    r1 = JsonFileRepository(p)
    r1.put("users", "u1", {"name": "가나다"})
    r2 = JsonFileRepository(p)
    assert r2.get("users", "u1")["name"] == "가나다" and not r2.is_empty


def test_ephemeral_collection_never_touches_the_file(tmp_path):
    """멱등키 캐시는 저장하지 않는다 → 파일 감시 도구(Live Server)의 새로고침 루프 방지."""
    import time
    p = tmp_path / "db.json"
    r = JsonFileRepository(str(p))
    r.put("users", "u1", {"name": "a"})
    m1 = p.stat().st_mtime_ns
    time.sleep(0.05)
    r.put("idempotency", "k1", {"body": "x", "status": 200, "media": "application/json"})
    with r.atomic():
        r.put("idempotency", "k2", {"body": "y", "status": 200, "media": "application/json"})
    assert p.stat().st_mtime_ns == m1 and r.get("idempotency", "k1")
    assert "idempotency" not in p.read_text(encoding="utf-8")
    with r.atomic():
        r.put("users", "u2", {"name": "b"})
    assert p.stat().st_mtime_ns != m1


def test_session_request_does_not_rewrite_data_file(tmp_path):
    import time
    from fastapi.testclient import TestClient
    from app.main import create_app
    from app.clock import Clock
    from app.seed.demo_seed import DEMO_NOW
    from tests.conftest import make_settings
    p = tmp_path / "db.json"
    app = create_app(make_settings(), JsonFileRepository(str(p)), Clock(DEMO_NOW))
    c = TestClient(app)
    tok = c.post("/auth/dev-login", json={"uid": "u_me"}, headers={"Idempotency-Key": "a"}).json()["token"]
    assert c.post("/auth/session", headers={"Authorization": "Bearer " + tok, "Idempotency-Key": "warm"}).status_code == 200   # 오늘 첫 접속 기록은 한 번 쓴다
    m1 = p.stat().st_mtime_ns
    time.sleep(0.05)
    for i in range(3):    # 화면을 열 때마다 호출되는 요청
        assert c.post("/auth/session", headers={"Authorization": "Bearer " + tok, "Idempotency-Key": f"k{i}"}).status_code == 200
    assert p.stat().st_mtime_ns == m1


# ---------- Firestore 전용: 기록·다시 읽기·되돌리기·중첩 배열 ----------
def test_firestore_persists_and_reloads():
    db = FakeFirestore()
    r = FirestoreRepository(db)
    r.put("approvals", "d1", {"fields": [["사업명", "물류"], ["금액", "2억"]], "n": 1})   # 배열 안의 배열
    r.add("users", {"name": "김서연"}, prefix="u_")
    r.put("idempotency", "k", {"x": 1})                                                   # 임시 컬렉션은 기록 안 함
    r.delete("c", "nothing")
    r2 = FirestoreRepository(db)
    assert r2.get("approvals", "d1") == {"fields": [["사업명", "물류"], ["금액", "2억"]], "n": 1, "id": "d1"}
    assert len(r2.find("users")) == 1 and r2.get("idempotency", "k") is None


def test_firestore_rollback_not_written():
    db = FakeFirestore()
    r = FirestoreRepository(db)
    r.put("c", "a", {"v": 1})
    with pytest.raises(RuntimeError):
        with r.atomic():
            r.update("c", "a", {"v": 2})
            r.put("c", "b", {"v": 9})
            raise RuntimeError("boom")
    with r.atomic():                      # 다음 커밋이 되돌린 문서를 잘못 쓰지 않는지
        r.put("c", "z", {"v": 0})
    r2 = FirestoreRepository(db)
    assert r2.get("c", "a")["v"] == 1 and r2.get("c", "b") is None and r2.get("c", "z")["v"] == 0


def test_firestore_batches_one_commit_per_atomic():
    db = FakeFirestore()
    r = FirestoreRepository(db)
    with r.atomic():
        for i in range(30):
            r.put("c", f"i{i}", {"v": i})
    assert db.commits == 1 and len(db.store["c"]) == 30


def test_firestore_prefix_isolates_environments():
    db = FakeFirestore()
    FirestoreRepository(db, prefix="test_").put("users", "a", {"n": 1})
    FirestoreRepository(db, prefix="prod_").put("users", "b", {"n": 2})
    assert [u["id"] for u in FirestoreRepository(db, prefix="test_").find("users")] == ["a"]
