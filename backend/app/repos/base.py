"""저장소 인터페이스. 서비스·도메인은 이 계약만 안다 (구현: memory / jsonfile / firestore(P7) / postgres(P9)).

규칙
- 조회는 필드 일치(where)·구간(between)·정렬만 허용(전체 스캔 금지 원칙, 인덱스 가능한 조건).
- 추가 전용 컬렉션(APPEND_ONLY)은 수정·삭제 불가. punches·users·weeks 는 삭제 불가.
- 여러 문서를 함께 바꾸는 지점은 atomic() 으로 감싼다(DB 전환 시 트랜잭션 지점).
구현 시점: Phase 0
"""
from abc import ABC, abstractmethod

APPEND_ONLY = frozenset({"audit", "budget_ledger", "comp_ledger", "leave_ledger", "payroll_items", "punch_flags", "work_logs"})
NO_DELETE = APPEND_ONLY | {"punches", "users", "weeks", "projects", "approvals", "orders"}


class Repository(ABC):
    @abstractmethod
    def get(self, coll: str, id: str): ...

    @abstractmethod
    def put(self, coll: str, id: str, doc: dict) -> dict: ...

    @abstractmethod
    def add(self, coll: str, doc: dict, prefix: str = "") -> dict: ...

    @abstractmethod
    def update(self, coll: str, id: str, fields: dict) -> dict: ...

    @abstractmethod
    def delete(self, coll: str, id: str) -> None: ...

    @abstractmethod
    def find(self, coll: str, where=None, order_by=None, desc=False, between=None, limit=None) -> list: ...

    @abstractmethod
    def atomic(self): ...
