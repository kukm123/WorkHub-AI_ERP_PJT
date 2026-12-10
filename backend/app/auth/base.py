"""AuthProvider 인터페이스: verify(token) -> Identity. 반환 형식은 모든 구현(dev/firebase/oidc)이 동일.
역할·상태의 정본은 우리 users 저장소이며, Identity 는 '누구인지'만 알려 준다.
구현 시점: Phase 0
"""
from dataclasses import dataclass
from typing import Protocol


@dataclass
class Identity:
    uid: str | None       # 우리 users 의 id (dev). 외부 제공자는 None 이고 email 로 매핑
    email: str | None
    name: str | None = None
    tv: int = 0           # 토큰 버전(권한 변경·정지 시 올려 기존 토큰 폐기)


class AuthProvider(Protocol):
    def issue(self, user: dict) -> str: ...
    def verify(self, token: str) -> Identity: ...
