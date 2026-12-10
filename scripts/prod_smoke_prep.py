"""운영 모드 점검용 데이터 준비: 운영 첫 기동(규칙·근로제도·공휴일) + 사업장 1곳 + 조직 1개 + 소유자·직원 계정, 세션 토큰 출력.
사용: DEV_MODE=0 DEPLOY_PROFILE=onprem FIREBASE_PROJECT_ID=... AUTH_SECRET=... DATA_FILE=... python scripts/prod_smoke_prep.py
(Firebase 없이 운영 모드 화면·GPS 규칙을 점검하기 위한 것. 실제 운영 데이터에는 쓰지 않는다.)"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.config import load_settings  # noqa: E402
from app.main import create_app  # noqa: E402

s = load_settings()
assert not s.dev_mode, "운영 모드(DEV_MODE=0)에서만 쓴다"
app = create_app(s)
repo = app.state.ctx.repo
with repo.atomic():
    repo.put("sites", "s1", {"name": "본사", "lat": 37.5348, "lng": 126.9023, "r": 300})
    repo.put("orgs", "o1", {"name": "운영본부", "kind": "본부", "parent": None, "regime": "R1", "pay": "comp", "head": None})
    hr = {"empNo": "T-0001", "dept": "운영본부", "rank": "사원", "hire": "2025-03-02", "org": "o1", "site": "s1", "regime": None, "type": "정규직", "wage": 0, "leave": 0}
    repo.put("users", "u_owner", {"name": "소유자", "email": s.owner_emails[0], "status": "active", "role": "owner", "hr": {**hr, "empNo": "T-0000"}, "tv": 0, "requested_at": "2026-12-01T09:00:00+09:00"})
    repo.put("users", "u_emp", {"name": "테스트직원", "email": "emp@company.kr", "status": "active", "role": "member", "hr": hr, "tv": 0, "requested_at": "2026-12-01T09:00:00+09:00"})
print(json.dumps({u: app.state.ctx.auth.issue(repo.get("users", u)) for u in ("u_owner", "u_emp")}))
