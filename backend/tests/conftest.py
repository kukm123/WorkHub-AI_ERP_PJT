"""공통 픽스처: 메모리 저장소 + 고정 Clock(2026-11-27 09:00 KST) + 데모 시드 + 역할별 인증 헤더.
구현 시점: Phase 0
"""
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.clock import Clock  # noqa: E402
from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.repos.memory import MemoryRepository  # noqa: E402
from app.seed.demo_seed import DEMO_NOW  # noqa: E402


def make_settings(**kw):
    base = dict(owner_emails=("owner@company.kr",), data_backend="memory", auth_backend="dev", dev_mode=True,
                dev_clock="", data_file="", auth_secret="test-secret", frontend_dir="/nonexistent", upload_dir="")
    base.update(kw)
    return Settings(**base)


@pytest.fixture
def app():
    return create_app(make_settings(), MemoryRepository(), Clock(DEMO_NOW))


@pytest.fixture
def ctx(app):
    return app.state.ctx


@pytest.fixture
def client(app):
    return TestClient(app)


@pytest.fixture
def auth(client):
    def _(uid):
        r = client.post("/auth/dev-login", json={"uid": uid})
        assert r.status_code == 200, r.text
        return {"Authorization": "Bearer " + r.json()["token"]}
    return _


def samples(lat, lng, acc=10):
    return [{"lat": lat + d, "lng": lng, "acc": acc} for d in (0, 0.00002, -0.00002)]


HQ = samples(37.5351, 126.9028)
BUSAN = samples(35.1796, 129.0756)
