# 개발 명령 모음 (Windows 에서 make 가 없으면 scripts/dev.ps1 사용)
# 구현 시점: Phase 0
PY ?= python

.PHONY: dev test reset job-auto-settle

dev: ## 로컬 기동 (http://localhost:8000)
	@test -f .env || cp .env.example .env
	cd backend && $(PY) -m uvicorn app.main:create_app --factory --reload --port 8000

test: ## 백엔드 전체 테스트
	cd backend && $(PY) -m pytest -q

reset: ## 개발 데이터(data/dev.json)를 지우고 다음 기동 때 시드로 다시 만든다
	rm -f data/dev.json

job-auto-settle: ## 직출·직퇴 자동 승인 배치
	cd backend && $(PY) -m app.jobs.run auto_settle
