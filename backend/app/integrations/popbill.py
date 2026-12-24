"""팝빌 홈택스 수집 API(전자세금계산서 매출·매입) 클라이언트.
규격: https://developers.popbill.com/en/api-reference/httaxinvoice/api/job · search · cert, 인증은 공식 SDK(linkhub)와 같은 방식(HMAC-SHA256 → 세션 토큰).
공식 SDK 를 쓰지 않는 까닭: 처음 만든 객체를 계속 돌려줘(싱글턴) 설정 화면에서 바꾼 키가 적용되지 않고, 요청 시간 제한이 없다.
"""
import base64
import binascii
import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone

import httpx

AUTH_URL = "https://auth.linkhub.co.kr"
API_URL = {False: "https://popbill.linkhub.co.kr", True: "https://popbill-test.linkhub.co.kr"}
SCOPES = ["member", "111"]          # 111 = 홈택스 전자세금계산서
TIMEOUT = 15
_tokens: dict = {}


class PopbillError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, str(message or "")[:200]


def _json(r) -> dict:
    try:
        d = r.json()
    except ValueError:
        raise PopbillError(r.status_code, f"팝빌 응답을 읽지 못했습니다(HTTP {r.status_code}).")
    if r.status_code != 200:
        d = d if isinstance(d, dict) else {}
        raise PopbillError(d.get("code", r.status_code), d.get("message") or f"팝빌 오류(HTTP {r.status_code})")
    return d


class Popbill:
    def __init__(self, link_id, secret, corp, user_id="", test=False, auth_url="", api_url=""):
        self.link_id, self.secret, self.corp, self.user_id, self.test = link_id, secret, corp, user_id, bool(test)
        self.auth_url, self.api_url = auth_url or AUTH_URL, api_url or API_URL[self.test]

    def _send(self, method, url, **kw):
        try:
            return _json(httpx.request(method, url, timeout=TIMEOUT, **kw))
        except httpx.HTTPError as e:
            raise PopbillError("network", f"팝빌 서버에 연결하지 못했습니다({type(e).__name__}).")

    def token(self) -> str:
        now = datetime.now(timezone.utc)
        key = hashlib.sha256("|".join((self.auth_url, self.link_id, self.secret, self.corp, str(self.test))).encode()).hexdigest()
        tok, until = _tokens.get(key, ("", now))
        if tok and now < until:
            return tok
        try:
            sec = base64.b64decode(self.secret, validate=True)
        except (binascii.Error, ValueError):
            raise PopbillError("secret", "비밀키(SecretKey) 형식이 올바르지 않습니다.")
        uri = "/" + ("POPBILL_TEST" if self.test else "POPBILL") + "/Token"
        body, dt = json.dumps({"access_id": self.corp, "scope": SCOPES}), now.strftime("%Y-%m-%dT%H:%M:%SZ")
        # '*' = 토큰을 쓰는 IP 를 묶지 않음(Cloud Run 은 나가는 IP 가 바뀐다)
        target = "\n".join(("POST", base64.b64encode(hashlib.sha256(body.encode()).digest()).decode(), dt, "*", "2.0", uri))
        sign = base64.b64encode(hmac.new(sec, target.encode(), hashlib.sha256).digest()).decode()
        r = self._send("POST", self.auth_url + uri, content=body, headers={
            "x-lh-date": dt, "x-lh-version": "2.0", "x-lh-forwarded": "*", "Authorization": f"LINKHUB {self.link_id} {sign}", "Content-Type": "application/json"})
        try:
            until = datetime.strptime(str(r.get("expiration"))[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc) - timedelta(minutes=2)
        except ValueError:
            until = now + timedelta(minutes=5)
        _tokens[key] = (r["session_token"], until)
        return r["session_token"]

    def call(self, method, path, params=None) -> dict:
        h = {"x-pb-version": "1.0", "Authorization": "Bearer " + self.token()}
        if self.user_id:
            h["x-pb-userid"] = self.user_id
        return self._send(method, self.api_url + path, params=params, headers=h)

    def is_member(self) -> bool:
        return self._send("GET", self.api_url + "/Join", params={"CorpNum": self.corp, "LID": self.link_id}, headers={"x-pb-version": "1.0"}).get("code") == 1

    def request_job(self, kind, sdate, edate) -> str:
        """kind = SELL | BUY. 전송일자(S) 기준(정기 수집 권장값)."""
        return self.call("POST", f"/HomeTax/Taxinvoice/{kind}", {"DType": "S", "SDate": sdate, "EDate": edate})["jobID"]

    def job_state(self, job) -> dict:
        return self.call("GET", f"/HomeTax/Taxinvoice/{job}/State")

    def search(self, job, page) -> dict:
        return self.call("GET", f"/HomeTax/Taxinvoice/{job}", {"Page": page, "PerPage": 1000, "Order": "A"})

    def detail(self, nts) -> dict:
        return self.call("GET", f"/HomeTax/Taxinvoice/{nts}")

    def print_url(self, nts) -> str:
        return self.call("GET", f"/HomeTax/Taxinvoice/{nts}/Print")["url"]

    def cert_url(self) -> str:
        return self.call("GET", "/HomeTax/Taxinvoice", {"TG": "CERT"})["url"]

    def login_check(self) -> dict:
        """홈택스 로그인 확인: 부서사용자 계정 → 공동인증서 순서. {ok, how, message, expires}"""
        msgs = []
        for how, path in (("부서사용자", "/HomeTax/Taxinvoice/DeptUser/Check"), ("공동인증서", "/HomeTax/Taxinvoice/CertCheck")):
            try:
                r = self.call("GET", path)
                if r.get("code") == 1:
                    exp = ""
                    if how == "공동인증서":
                        try:
                            exp = str(self.call("GET", "/HomeTax/Taxinvoice/CertInfo").get("certificateExpiration") or "")[:8]
                        except PopbillError:
                            pass
                    return {"ok": True, "how": how, "message": f"{how}로 홈택스 로그인 확인", "expires": exp}
                msgs.append(f"{how}: {r.get('message')}")
            except PopbillError as e:
                if e.code == "network":
                    raise
                msgs.append(f"{how}: {e.message}")
        return {"ok": False, "how": "", "message": " / ".join(msgs)[:300], "expires": ""}
