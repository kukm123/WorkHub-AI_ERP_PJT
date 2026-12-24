"""홈택스 매입·매출: 권한(소유자·담당자·전사 관리자), 키 보호, 수집(요청→상태→저장, 이어 하기, 실패), 집계·검색·상세. 오늘 = 2026-11-27."""
import base64
import hashlib
import hmac
import json

import httpx
import pytest

from app.integrations import popbill
from app.services import tax_service as T

SECRET = base64.b64encode(b"workhub-test-secret").decode()
CORP = "1234567890"


def inv(nts, d, kind, name, supply, num="2208112345", **kw):
    me, you = {"CorpNum": CORP, "CorpName": "우리회사", "CEOName": "대표"}, {"CorpNum": num, "CorpName": name, "CEOName": "홍길동"}
    s, b = (me, you) if kind == "SELL" else (you, me)
    return {"ntsconfirmNum": nts.ljust(24, "0"), "writeDate": d, "issueDate": d, "sendDate": d, "taxType": "과세", "purposeType": "청구", "modifyYN": False, "itemName": "용역",
            "supplyCostTotal": str(supply), "taxTotal": str(supply // 10), "totalAmount": str(supply + supply // 10),
            **{"invoicer" + k: v for k, v in s.items()}, **{"invoicee" + k: v for k, v in b.items()}, "invoiceeType": "사업자", **kw}


class Fake:
    """팝빌 흉내: 토큰 서명을 공식 방식대로 다시 계산해 확인하고, 작업은 두 번째 상태 확인 때 끝난다."""
    def __init__(self):
        self.rows = {"SELL": [], "BUY": []}
        self.jobs, self.calls, self.fail, self.member, self.slow = {}, [], None, 1, 1

    def __call__(self, method, url, params=None, headers=None, content=None, timeout=None):
        u, path = httpx.URL(url), httpx.URL(url).path
        self.calls.append((method, path, dict(params or {})))
        ok = lambda d, s=200: httpx.Response(s, json=d)
        if "auth." in u.host:
            h = headers
            t = f"POST\n{base64.b64encode(hashlib.sha256(content.encode()).digest()).decode()}\n{h['x-lh-date']}\n*\n2.0\n{path}"
            want = base64.b64encode(hmac.new(base64.b64decode(SECRET), t.encode(), hashlib.sha256).digest()).decode()
            if h["Authorization"] != f"LINKHUB LINK {want}" or json.loads(content) != {"access_id": CORP, "scope": ["member", "111"]}:
                return ok({"code": -99000001, "message": "인증 실패"}, 400)
            return ok({"session_token": "tok", "expiration": "2099-01-01T00:00:00.000Z"})
        if path == "/Join":
            return ok({"code": self.member, "message": ""})
        assert headers["Authorization"] == "Bearer tok"
        p = path.replace("/HomeTax/Taxinvoice", "").strip("/")
        if p in ("SELL", "BUY"):
            j = f"{len(self.jobs) + 1:018d}"
            self.jobs[j] = {"kind": p, "n": 0, **params}
            return ok({"jobID": j})
        if p.endswith("/State"):
            j = self.jobs[p[:-6]]
            j["n"] += 1
            if j["n"] <= self.slow:
                return ok({"jobState": 2})
            return ok({"jobState": 3, "errorCode": -11000001, "errorReason": self.fail} if self.fail else {"jobState": 3, "errorCode": 1})
        if p in self.jobs:
            j = self.jobs[p]
            hit = [r for r in self.rows[j["kind"]] if j["SDate"] <= r["sendDate"] <= j["EDate"]]
            return ok({"pageCount": max(1, len(hit)), "list": hit[params["Page"] - 1:params["Page"]]})       # 한 장에 1건(쪽 넘김 확인)
        if p == "DeptUser/Check":
            return ok({"code": 1, "message": "로그인 성공"})
        if p.endswith("/Print"):
            return ok({"url": "https://www.popbill.com/x"})
        if p == "" and params == {"TG": "CERT"}:
            return ok({"url": "https://www.popbill.com/cert"})
        if len(p) == 24:
            r = next(x for k in self.rows.values() for x in k if x["ntsconfirmNum"] == p)
            return ok({**r, "invoicerAddr": "서울", "invoiceeCorpNum": r["invoiceeCorpNum"], "remark1": "비고",
                       "detailList": [{"serialNum": 1, "purchaseDT": r["writeDate"], "itemName": "개발 용역", "qty": "2", "unitCost": "50", "supplyCost": r["supplyCostTotal"], "tax": r["taxTotal"]}]})
        return ok({"code": -1, "message": "모르는 요청 " + p}, 400)


@pytest.fixture
def pb(monkeypatch):
    f = Fake()
    popbill._tokens.clear()
    monkeypatch.setattr(popbill.httpx, "request", f)
    monkeypatch.setattr(T.time, "sleep", lambda s: None)
    return f


CONF = {"link_id": "LINK", "secret": SECRET, "corp": "123-45-67890"}


def connect(client, h, **kw):
    r = client.put("/tax/config", headers=h, json={**CONF, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_permissions_and_manager_grant(client, auth, pb):
    own, adm, me = auth("u_owner"), auth("u_fm"), auth("u_me")
    codes = lambda h: [client.get(p, headers=h).status_code for p in ("/tax/config", "/tax/board", "/tax/invoices?year=2026")]
    assert codes(own) == [200, 200, 200] and codes(adm) == [403, 200, 200] and codes(me) == [403, 403, 403] and codes(auth("u_tl")) == [403, 403, 403]
    assert client.post("/tax/managers/u_me", headers=adm, json={"on": True}).status_code == 403              # 지정은 소유자만
    assert next(u for u in client.post("/tax/managers/u_me", headers=own, json={"on": True}).json()["users"] if u["id"] == "u_me")["on"]
    assert codes(me) == [200, 200, 200] and client.post("/auth/session", headers=me).json()["tax_manager"] is True
    assert client.post("/tax/managers/u_jh", headers=me, json={"on": True}).status_code == 403 and "users" not in client.get("/tax/config", headers=me).json()
    assert client.get("/admin/dashboard", headers=me).status_code == 403                                      # 다른 관리자 화면은 그대로 막힘
    client.post("/tax/managers/u_me", headers=own, json={"on": False})
    assert codes(me) == [403, 403, 403]


def test_config_hides_secret_and_validates(client, auth, ctx, pb):
    h = auth("u_owner")
    for bad in ({"corp": "123"}, {"link_id": "a b"}, {"every": 2}, {"since": "2010-01-01"}, {"secret": ""}):
        assert client.put("/tax/config", headers=h, json={**CONF, **bad}).status_code == 400, bad
    d = connect(client, h)
    raw = json.dumps([d, client.get("/tax/config", headers=h).json(), ctx.repo.get("integrations", "hometax"), ctx.repo.find("audit")], ensure_ascii=False)
    assert SECRET not in raw and d["secret_tail"] == SECRET[-4:] and d["corp"] == CORP
    t = client.post("/tax/config/test", headers=h).json()["tested"]
    assert t["ok"] and [s["ok"] for s in t["steps"]] == [True] * 3
    assert client.post("/tax/config/cert-url", headers=h).json()["url"].startswith("https://")
    pb.member = 0
    assert "연동회원" in client.post("/tax/config/test", headers=h).json()["tested"]["steps"][0]["message"]
    client.put("/tax/config", headers=h, json={"secret": base64.b64encode(b"wrong").decode()})
    pb.member = 1
    t = client.post("/tax/config/test", headers=h).json()["tested"]
    assert not t["ok"] and t["steps"][-1]["message"] == "인증 실패"                                             # 바꾼 키가 바로 적용됨
    assert not client.delete("/tax/config", headers=h).json()["connected"] and not ctx.repo.get("integrations", "hometax")["secret_enc"]


def test_sync_board_list_detail(client, auth, ctx, pb):
    h = auth("u_owner")
    pb.rows["SELL"] = [inv("A1", "20260115", "SELL", "한빛유통", 1000000, num="3058112345"), inv("A2", "20261110", "SELL", "대성건설", 500000),
                       inv("A3", "20261112", "SELL", "대성건설", -100000, modifyYN=True, orgNTSConfirmNum="A2".ljust(24, "0")),
                       inv("A4", "20261113", "SELL", "김개인", 30000, num="9001011234567", invoiceeType="개인")]
    pb.rows["BUY"] = [inv("B1", "20261105", "BUY", "사무용품점", 200000, num="1108198765")]
    connect(client, h)
    r = client.post("/tax/sync", headers=h, json={}).json()
    assert not r["running"] and r["new"] == 5 and r["last_error"] is None, r
    asks = [c for c in pb.calls if c[1].endswith(("/SELL", "/BUY"))]
    assert len(asks) == 8 and all(c[2]["DType"] == "S" for c in asks) and asks[0][2]["SDate"] == "20260101" and asks[-1][2]["EDate"] == "20261127"
    b = client.get("/tax/board", headers=h).json()
    assert b["total"]["SELL"] == {"n": 4, "supply": 1430000, "tax": 143000} and b["months"][10]["SELL"]["supply"] == 430000 and b["months"][10]["BUY"]["supply"] == 200000
    assert b["top"]["SELL"][0] == {"name": "한빛유통", "v": 1000000}
    assert "9001011234567" not in json.dumps(ctx.repo.find("tax_invoices"), ensure_ascii=False)                # 주민등록번호는 저장하지 않음
    L = lambda q: client.get("/tax/invoices?year=2026&" + q, headers=h).json()
    assert L("")["total"] == 5 and L("month=11&kind=SELL")["total"] == 3 and L("q=사무용품")["total"] == 1 and L("q=110-81")["total"] == 1
    iid = L("q=김개인")["rows"][0]["id"]
    d = client.get("/tax/invoices/" + iid, headers=h).json()
    assert d["detail"]["items"][0]["name"] == "개발 용역" and d["buyer"]["num"] == "" and "9001011234567" not in json.dumps(ctx.repo.get("tax_invoices", iid))
    n = len(pb.calls)
    client.get("/tax/invoices/" + iid, headers=h)
    assert len(pb.calls) == n                                                                                 # 상세는 한 번만 받는다
    assert client.post(f"/tax/invoices/{iid}/print", headers=h).json()["url"].startswith("https://")
    assert client.get("/tax/invoices/none", headers=h).status_code == 404
    # 다시 받아도 중복 없음, 3일 전부터만 요청
    pb.calls.clear()
    assert client.post("/tax/sync", headers=h, json={}).json()["new"] == 0
    assert [c[2]["SDate"] for c in pb.calls if c[1].endswith("/SELL")] == ["20261124"] and L("")["total"] == 5
    # 다른 회사로 바꾸면 이전 회사 자료가 섞이지 않는다
    connect(client, h, corp="9998887776")
    assert client.get("/tax/board", headers=h).json()["total"]["SELL"]["n"] == 0


def test_tick_interval_resume_and_failure(client, auth, ctx, pb):
    h = auth("u_owner")
    assert client.post("/jobs/hometax-tick").json() == {"run": False}                                         # 연결 전
    connect(client, h, since="2026-11-01")
    pb.rows["SELL"] = [inv("A1", "20261110", "SELL", "한빛유통", 1000)]
    assert client.post("/jobs/hometax-tick").json() == {"run": True, "left": 0}
    assert client.post("/jobs/hometax-tick").json() == {"run": False}                                         # 간격(6시간) 전
    ctx.repo.update("integrations", "hometax", {"last_try": "2026-11-27T02:00:00+09:00"})
    pb.fail = "홈택스 로그인 실패"
    client.post("/jobs/hometax-tick")
    c = ctx.repo.get("integrations", "hometax")
    assert c["queue"] == [] and c["last_error"]["message"] == "홈택스 로그인 실패" and c["cursor"]["SELL"] == "2026-11-27"
    # 오래 걸려 끊긴 수집은 다음 호출이 이어 한다
    pb.fail, pb.slow = None, 10 ** 6
    T.start(ctx)
    T.advance(ctx, 0.05)
    assert len(ctx.repo.get("integrations", "hometax")["queue"]) == 2
    asked = len(pb.jobs)
    pb.slow = 0
    assert client.post("/tax/sync", headers=h, json={"again": True}).json()["last_error"] is None and len(pb.jobs) == asked
    client.put("/tax/config", headers=h, json={"on": False})
    ctx.repo.update("integrations", "hometax", {"last_try": ""})
    assert client.post("/jobs/hometax-tick").json() == {"run": False}                                         # 자동 갱신을 끄면 돌지 않음


def test_jobs_route_closed_in_production(ctx, pb):
    import dataclasses
    from fastapi.testclient import TestClient
    from app.main import create_app
    app = create_app(ctx.settings, ctx.repo, ctx.clock, seed=False)
    app.state.ctx.settings = dataclasses.replace(ctx.settings, dev_mode=False)
    assert TestClient(app).post("/jobs/hometax-tick").status_code == 403
