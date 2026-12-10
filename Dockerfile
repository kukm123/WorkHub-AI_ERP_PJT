# 모든 배포 형태(baas·vps·onprem) 공통 컨테이너 이미지. 설정은 환경변수로만 받는다(비밀값·환경 고정값을 이미지에 넣지 않는다).
#   docker build -t workhub .                      # Firebase(BaaS) 의존성 포함(기본)
#   docker build --build-arg EXTRAS= -t workhub .  # vps·onprem: Firebase 저장소 의존성 없이(로그인은 Firebase 인증이면 baas 로 빌드)
# 구현 시점: Phase 0 · T0(의존성 정리)
FROM python:3.12-slim
ARG EXTRAS=baas
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv
RUN pip install "fastapi>=0.110" "uvicorn>=0.27" "pydantic>=2" "httpx>=0.27" "cryptography>=42" "markitdown[pdf,docx,pptx,xlsx]>=0.1.10" "pypdf>=4" \
 && if [ "$EXTRAS" = "baas" ]; then pip install "google-cloud-firestore>=2.16" "google-auth>=2.28" "requests>=2.31"; fi
COPY backend/app /srv/backend/app
COPY backend/pyproject.toml /srv/backend/pyproject.toml
COPY frontend /srv/frontend
ENV FRONTEND_DIR=/srv/frontend DATA_FILE=/srv/data/data.json UPLOAD_DIR=/srv/data/uploads DEV_MODE=0
WORKDIR /srv/backend
RUN useradd -m -u 10001 app && mkdir -p /srv/data && chown -R app /srv/data
USER app
EXPOSE 8080
# Cloud Run 은 PORT 환경변수로 포트를 알려 준다(기본 8080)
CMD ["sh", "-c", "exec python -m uvicorn app.main:create_app --factory --host 0.0.0.0 --port ${PORT:-8080} --proxy-headers --forwarded-allow-ips='*'"]
