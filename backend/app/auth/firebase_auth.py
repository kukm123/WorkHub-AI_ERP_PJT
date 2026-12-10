"""
Firebase 인증(Google 로그인) — AUTH_BACKEND=firebase.

흐름: 브라우저가 Firebase JS 로 Google 로그인 → Firebase ID 토큰을 POST /auth/firebase 로 보냄
     → 서버가 Google 공개키로 서명·만료·대상(프로젝트 ID)·이메일 확인을 검증 → 이메일로 우리 users 와 매핑(없으면 가입 신청, OWNER_EMAILS 면 소유자)
     → 우리 세션 토큰(HMAC, 토큰 버전으로 즉시 폐기 가능)을 발급. 이후 요청은 지금과 똑같이 우리 세션 토큰으로 인증한다.
- 역할·상태의 정본은 우리 users 저장소다(Firebase Custom Claims 를 쓰지 않음).
- 이메일 인증이 안 된 계정은 거절한다.
구현 시점: Phase 7
"""
from app.errors import unauthorized


def make_verifier(project_id: str):
    """Firebase ID 토큰 검증 함수를 만든다. 반환 함수: token -> {"email","name","uid"}"""
    from google.auth.transport import requests as g_requests
    from google.oauth2 import id_token

    req = g_requests.Request()

    def verify(token: str) -> dict:
        try:
            claims = id_token.verify_firebase_token(token, req, audience=project_id)
        except Exception as e:            # 서명·만료·대상 불일치 등 — 원문은 노출하지 않는다
            raise unauthorized("Google 로그인 확인에 실패했습니다. 다시 로그인하세요.", "firebase_invalid") from e
        if not claims or claims.get("iss") != f"https://securetoken.google.com/{project_id}":
            raise unauthorized("다른 프로젝트의 로그인입니다.", "firebase_invalid")
        if not claims.get("email") or not claims.get("email_verified"):
            raise unauthorized("이메일이 확인된 Google 계정으로 로그인하세요.", "firebase_email")
        return {"email": claims["email"].lower(), "name": claims.get("name") or "", "uid": claims.get("user_id") or claims.get("sub")}
    return verify
