"""애플리케이션 컨텍스트(설정·저장소·시각·인증). 라우터는 auth.roles 의 의존성과 get_ctx 를 쓴다.
구현 시점: Phase 0
"""
from dataclasses import dataclass

from app.auth.base import AuthProvider
from app.clock import Clock
from app.config import Settings
from app.repos.base import Repository


@dataclass
class AppContext:
    settings: Settings
    repo: Repository
    clock: Clock
    auth: AuthProvider
    ai: object = None      # 테스트용 대체 AI 클라이언트. None 이면 agent/hub.py 가 작업별 연결(환경변수 키·AI 연결 설정)을 고른다
    verify_firebase: object = None   # Firebase ID 토큰 검증 함수(AUTH_BACKEND=firebase). 테스트는 가짜로 바꿔 끼운다
