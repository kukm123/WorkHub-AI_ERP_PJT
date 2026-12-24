"""홈택스 매입·매출(전자세금계산서) 연결·자동 수집·조회.
- 연결 설정: 소유자 + 소유자가 지정한 담당자(user.tax_manager). 조회: 소유자·전사 관리자·담당자.
- 비밀키는 암호화해 저장하고 끝 4자리만 보여 준다. 홈택스 인증서·계정은 받지 않는다(팝빌 창에서 등록).
- 수집: 매출(SELL)·매입(BUY)을 전송일자 기준으로 요청 → 상태 확인 → 저장. 요청은 3개월 이하로 나눈다. 진행 상태(queue)를 저장해 서버가 꺼져도 이어서 한다.
  처음은 시작일부터, 다음부터는 마지막 수집일 3일 전부터 다시 받는다(승인번호로 덮어써 중복 없음).
- 공급받는자가 개인이면 번호 칸이 주민등록번호이므로 저장하지 않는다.
"""
import re
import threading
import time
from datetime import datetime, timedelta

from app.agent.hub import decrypt_key, encrypt_key
from app.audit import record
from app.domain.dates import add_days, is_date
from app.errors import AppError, bad_request, conflict, forbidden, not_found
from app.integrations.popbill import Popbill, PopbillError

CONF, CONF_ID, INV = "integrations", "hometax", "tax_invoices"
KINDS = {"SELL": "매출", "BUY": "매입"}
EVERY = (1, 3, 6, 12, 24)
CHUNK = 85            # 한 번에 요청하는 날짜 수(팝빌 최대 3개월)
OVERLAP = 3
PER = 50
JOB_LIFE = 50 * 60    # 작업아이디는 1시간만 유효
_lock = threading.Lock()


# ---------- 권한 ----------
def can_manage(u) -> bool:
    return u["role"] == "owner" or bool(u.get("tax_manager"))


def can_view(u) -> bool:
    return can_manage(u) or u["role"] == "admin"


def need(u, ok) -> None:
    if not ok(u):
        raise forbidden("매입·매출 권한이 없습니다. 소유자에게 담당자 지정을 요청하세요.", "tax_forbidden")


def set_manager(ctx, actor, uid, on: bool) -> dict:
    t = ctx.repo.get("users", uid)
    if not t or t["status"] != "active":
        raise bad_request("활성 직원만 지정할 수 있습니다.")
    if t["role"] == "owner":
        raise bad_request("소유자는 이미 모든 권한이 있습니다.")
    if bool(t.get("tax_manager")) != bool(on):
        ctx.repo.update("users", uid, {"tax_manager": bool(on)})
        record(ctx, actor, "매입·매출 담당자 지정" if on else "매입·매출 담당자 해제", t)
    return view(ctx, actor)


# ---------- 연결 설정 ----------
def conf(ctx) -> dict:
    return ctx.repo.get(CONF, CONF_ID) or {}


def _connected(c) -> bool:
    return bool(c.get("link_id") and c.get("secret_enc") and c.get("corp"))


def _client(ctx, c) -> Popbill:
    if not _connected(c):
        raise conflict("홈택스 연결이 설정되지 않았습니다.", "tax_not_connected")
    sec = decrypt_key(ctx.settings.auth_secret, c["secret_enc"])
    if not sec:
        raise conflict("저장된 비밀키를 읽을 수 없습니다. 비밀키를 다시 입력하세요.", "tax_secret")
    s = ctx.settings
    return Popbill(c["link_id"], sec, c["corp"], c.get("user_id", ""), c.get("test"), s.popbill_auth_url, s.popbill_api_url)


def _next(c) -> str:
    if not (c.get("on") and _connected(c)):
        return ""
    return (datetime.fromisoformat(c["last_try"]) + timedelta(hours=c.get("every", 6))).isoformat(timespec="minutes") if c.get("last_try") else "곧"


def status(c) -> dict:
    return {"connected": _connected(c), "on": bool(c.get("on")), "test": bool(c.get("test")), "every": c.get("every", 6), "running": bool(c.get("queue")),
            "last_ok": c.get("last_ok", ""), "last_error": c.get("last_error"), "next": _next(c), "corp": c.get("corp", "")}


def view(ctx, user) -> dict:
    c = conf(ctx)
    out = {**status(c), "link_id": c.get("link_id", ""), "secret_tail": c.get("secret_tail", ""), "user_id": c.get("user_id", ""),
           "since": c.get("since") or ctx.clock.today()[:4] + "-01-01", "tested": c.get("tested"), "count": len(_mine(ctx, c)) if c.get("corp") else 0,
           "is_owner": user["role"] == "owner"}
    if user["role"] == "owner":
        us = [u for u in ctx.repo.find("users", {"status": "active"}, order_by="name") if u["role"] != "owner"]
        out["users"] = [{"id": u["id"], "name": u["name"], "email": u.get("email", ""), "on": bool(u.get("tax_manager"))} for u in us]
    return out


def save(ctx, actor, b: dict) -> dict:
    cur = conf(ctx)
    link, corp, uid = (str(b.get(k, cur.get(k, "")) or "").strip() for k in ("link_id", "corp", "user_id"))
    corp, sec = re.sub(r"\D", "", corp), str(b.get("secret") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]{2,50}", link):
        raise bad_request("링크아이디(LinkID)를 확인하세요.")
    if len(corp) != 10:
        raise bad_request("사업자등록번호 10자리를 입력하세요.")
    if len(uid) > 50 or re.search(r"\s", uid):
        raise bad_request("팝빌 아이디를 확인하세요.")
    if len(sec) > 200 or re.search(r"\s", sec):
        raise bad_request("비밀키(SecretKey)를 확인하세요.")
    if not sec and not cur.get("secret_enc"):
        raise bad_request("비밀키(SecretKey)를 입력하세요.")
    every = b.get("every", cur.get("every", 6))
    if every not in EVERY:
        raise bad_request("자동 갱신 간격을 확인하세요.")
    today = ctx.clock.today()
    since = str(b.get("since") or cur.get("since") or today[:4] + "-01-01")
    if not is_date(since) or not (add_days(today, -365 * 5) <= since <= today):
        raise bad_request("가져오기 시작일은 최근 5년 안의 날짜여야 합니다.")
    d = {"provider": "popbill", "link_id": link, "corp": corp, "user_id": uid, "test": bool(b.get("test", cur.get("test", False))), "every": every,
         "since": since, "on": bool(b.get("on", cur.get("on", True))), "ver": int(cur.get("ver", 0)) + 1}
    if sec:
        d.update(secret_enc=encrypt_key(ctx.settings.auth_secret, sec), secret_tail=sec[-4:])
    moved = (cur.get("corp"), cur.get("test")) != (corp, d["test"]) or cur.get("since", since) > since
    if moved:                       # 다른 회사·환경이거나 시작일을 앞당기면 처음부터 다시 받는다
        d.update(cursor={}, last_ok="", last_try="")
    if moved or sec or link != cur.get("link_id") or uid != cur.get("user_id"):
        d.update(tested=None, queue=[], last_error=None)
    ctx.repo.put(CONF, CONF_ID, {**cur, **d})
    record(ctx, actor, "홈택스 연결 변경" if cur else "홈택스 연결 추가", None,
           f"사업자 {corp[:3]}-{corp[3:5]}-{corp[5:]} · {'테스트' if d['test'] else '운영'} · {every}시간마다 · 자동 {'켜짐' if d['on'] else '꺼짐'}" + (" · 비밀키 변경" if sec else ""))
    return view(ctx, actor)


def disconnect(ctx, actor) -> dict:
    c = conf(ctx)
    if c:
        c.update(link_id="", secret_enc="", secret_tail="", user_id="", on=False, queue=[], tested=None, last_error=None, ver=int(c.get("ver", 0)) + 1)
        ctx.repo.put(CONF, CONF_ID, c)
        record(ctx, actor, "홈택스 연결 해제", None, "이미 받은 세금계산서는 유지")
    return view(ctx, actor)


def test(ctx, actor) -> dict:
    c, steps = conf(ctx), []
    cl = _client(ctx, c)
    try:
        ok = cl.is_member()
        steps.append({"name": "팝빌 연동회원", "ok": ok, "message": "확인됨" if ok else "이 사업자번호는 링크아이디의 연동회원이 아닙니다. 팝빌에서 연동회원 가입을 먼저 하세요."})
        if ok:
            cl.token()
            steps.append({"name": "API 키", "ok": True, "message": "인증됨"})
            r = cl.login_check()
            steps.append({"name": "홈택스 로그인", "ok": r["ok"], "message": r["message"] + (f" · 인증서 만료 {r['expires'][:4]}-{r['expires'][4:6]}-{r['expires'][6:]}" if r["expires"] else "")})
    except PopbillError as e:
        steps.append({"name": "API 키" if len(steps) == 1 else "연결", "ok": False, "message": e.message})
    res = {"ok": len(steps) == 3 and all(s["ok"] for s in steps), "steps": steps, "at": ctx.clock.now().isoformat(timespec="seconds")}
    if conf(ctx).get("ver") == c.get("ver"):
        ctx.repo.update(CONF, CONF_ID, {"tested": res})
    record(ctx, actor, "홈택스 연결 확인", None, "성공" if res["ok"] else "실패")
    return view(ctx, actor)


def _ask(fn):
    try:
        return fn()
    except PopbillError as e:
        raise AppError(502, "tax_provider", "팝빌: " + e.message)


def _popup(url) -> dict:
    if not str(url).startswith("https://"):
        raise AppError(502, "tax_provider", "팝빌이 돌려준 주소가 올바르지 않습니다.")
    return {"url": url}


def cert_url(ctx) -> dict:
    return _popup(_ask(_client(ctx, conf(ctx)).cert_url))


# ---------- 수집 ----------
_ymd = lambda d: d.replace("-", "")
_iso = lambda s: f"{s[:4]}-{s[4:6]}-{s[6:8]}" if re.fullmatch(r"\d{8}", str(s or "")[:8]) else ""


def _int(v) -> int:
    try:
        return int(float(str(v).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def _party(r, p) -> dict:
    num = re.sub(r"\D", "", str(r.get(p + "CorpNum") or ""))
    t = r.get(p + "Type") or ("사업자" if len(num) <= 10 else "개인")
    return {"num": num if len(num) == 10 else "", "type": t, "name": r.get(p + "CorpName") or "", "ceo": r.get(p + "CEOName") or ""}


def _doc(c, kind, r) -> dict:
    s, b = _party(r, "invoicer"), _party(r, "invoicee")
    return {"corp": c["corp"], "test": bool(c.get("test")), "kind": kind, "nts": str(r["ntsconfirmNum"]), "date": _iso(r.get("writeDate")), "issued": _iso(r.get("issueDate")),
            "sent": _iso(r.get("sendDate")), "tax_type": r.get("taxType") or "", "purpose": r.get("purposeType") or "", "modified": bool(r.get("modifyYN")),
            "org_nts": r.get("orgNTSConfirmNum") or "", "supply": _int(r.get("supplyCostTotal")), "tax": _int(r.get("taxTotal")), "total": _int(r.get("totalAmount")),
            "item": r.get("itemName") or "", "remark": r.get("remark1") or "", "seller": s, "buyer": b, "partner": (b if kind == "SELL" else s)["name"]}


def _store(ctx, c, kind, rows) -> int:
    n = 0
    with ctx.repo.atomic():
        for r in rows:
            if not re.fullmatch(r"[0-9A-Za-z]{24}", str(r.get("ntsconfirmNum") or "")):
                continue
            d = _doc(c, kind, r)
            iid = f"{c['corp']}_{'T' if d['test'] else 'R'}_{kind[0]}_{d['nts']}"
            old = ctx.repo.get(INV, iid)
            if old and all(old.get(k) == v for k, v in d.items()):
                continue
            ctx.repo.put(INV, iid, {**(old or {}), **d})
            n += 0 if old else 1
    return n


def start(ctx) -> None:
    """이번에 받을 기간을 나눠 줄 세운다(이미 진행 중이면 그대로)."""
    c = conf(ctx)
    if c.get("queue") or not _connected(c):
        return
    today, parts = ctx.clock.today(), {}
    for k in KINDS:
        a = add_days((c.get("cursor") or {}).get(k) or "", -OVERLAP) if (c.get("cursor") or {}).get(k) else c["since"]
        parts[k] = []
        while a <= today:
            b = min(add_days(a, CHUNK - 1), today)
            parts[k].append({"kind": k, "from": a, "to": b, "job": "", "asked": 0})
            a = add_days(b, 1)
    q = [x for i in range(max(map(len, parts.values()))) for k in KINDS for x in parts[k][i:i + 1]]
    ctx.repo.update(CONF, CONF_ID, {"queue": q, "last_try": ctx.clock.now().isoformat(timespec="seconds"), "new": 0})


def advance(ctx, budget: float = 20) -> None:
    """줄 세운 수집을 시간(초) 안에서 이어 한다. 남으면 다음 호출이 이어 받는다."""
    if not _lock.acquire(blocking=False):
        return
    try:
        c, t0 = conf(ctx), time.monotonic()
        q, ver = c.get("queue") or [], c.get("ver")
        if not q:
            return
        same = lambda: conf(ctx).get("ver") == ver        # 도중에 설정이 바뀌면 결과를 버린다
        try:
            cl = _client(ctx, c)
            while q and time.monotonic() - t0 < budget:
                moved = False
                for j in q[:2]:                              # 매출·매입 하나씩 함께
                    if not j["job"] or time.time() - j["asked"] > JOB_LIFE:
                        j.update(job=cl.request_job(j["kind"], _ymd(j["from"]), _ymd(j["to"])), asked=time.time())
                    st = cl.job_state(j["job"])
                    if str(st.get("jobState")) != "3":
                        continue
                    if st.get("errorCode") != 1:
                        raise PopbillError(st.get("errorCode"), st.get("errorReason") or "홈택스 수집 실패")
                    rows, page, pages = [], 1, 1
                    while page <= pages:
                        r = cl.search(j["job"], page)
                        rows, pages, page = rows + (r.get("list") or []), int(r.get("pageCount") or 1), page + 1
                    if not same():
                        return
                    c["new"] = c.get("new", 0) + _store(ctx, c, j["kind"], rows)
                    c["cursor"] = {**(c.get("cursor") or {}), j["kind"]: j["to"]}
                    q, moved = [x for x in q if x is not j], True
                    if not q:
                        c.update(last_ok=ctx.clock.now().isoformat(timespec="seconds"), last_error=None)
                if not same():
                    return
                ctx.repo.update(CONF, CONF_ID, {"queue": q, "cursor": c.get("cursor") or {}, "new": c.get("new", 0), "last_ok": c.get("last_ok", ""), "last_error": c.get("last_error")})
                if q and not moved:
                    time.sleep(1)
        except (PopbillError, AppError) as e:                # 이번 차례는 멈추고 다음 갱신 때 멈춘 기간부터 다시
            if same():
                ctx.repo.update(CONF, CONF_ID, {"queue": [], "last_error": {"at": ctx.clock.now().isoformat(timespec="seconds"), "message": e.message}})
    finally:
        _lock.release()


def sync_now(ctx, actor, again: bool = False) -> dict:
    """[지금 가져오기]. 오래 걸리면 화면이 again 으로 이어 부른다."""
    _client(ctx, conf(ctx))
    if not again:
        start(ctx)
        record(ctx, actor, "홈택스 매입·매출 가져오기")
    advance(ctx, 15)
    c = conf(ctx)
    return {**status(c), "new": c.get("new", 0)}


def tick(ctx) -> dict:
    """예약 호출(5분마다): 진행 중인 수집을 잇거나, 정한 간격이 지났으면 새로 시작한다."""
    c = conf(ctx)
    if not (c.get("on") and _connected(c)):
        return {"run": False}
    if not c.get("queue"):
        if c.get("last_try") and ctx.clock.now() < datetime.fromisoformat(c["last_try"]) + timedelta(hours=c.get("every", 6)):
            return {"run": False}
        start(ctx)
    advance(ctx, 30)
    return {"run": True, "left": len(conf(ctx).get("queue") or [])}


# ---------- 조회 ----------
def _mine(ctx, c, **where) -> list:
    return ctx.repo.find(INV, {"corp": c.get("corp"), "test": bool(c.get("test")), **where}, order_by="date", desc=True)


def board(ctx, user, year=None) -> dict:
    c, today = conf(ctx), ctx.clock.today()
    rows = _mine(ctx, c) if c.get("corp") else []
    year = year if isinstance(year, int) and 2000 <= year <= 2100 else int(today[:4])
    zero = lambda: {"n": 0, "supply": 0, "tax": 0}
    months, tot, top = [{"SELL": zero(), "BUY": zero()} for _ in range(12)], {"SELL": zero(), "BUY": zero()}, {"SELL": {}, "BUY": {}}
    for r in rows:
        if r["date"][:4] != str(year):
            continue
        for x in (months[int(r["date"][5:7]) - 1][r["kind"]], tot[r["kind"]]):
            x["n"], x["supply"], x["tax"] = x["n"] + 1, x["supply"] + r["supply"], x["tax"] + r["tax"]
        p = (r["buyer"] if r["kind"] == "SELL" else r["seller"])
        k = p["num"] or p["name"]
        t = top[r["kind"]].setdefault(k, {"name": p["name"] or "(이름 없음)", "v": 0})
        t["v"] += r["supply"]
    return {"status": status(c), "can_manage": can_manage(user), "today": today, "year": year, "months": months, "total": tot,
            "top": {k: sorted(v.values(), key=lambda x: -x["v"])[:5] for k, v in top.items()}}


def _brief(r) -> dict:
    return {k: r[k] for k in ("id", "kind", "date", "partner", "item", "supply", "tax", "total", "tax_type", "purpose", "modified")}


def invoices(ctx, year: int, month: int = 0, kind: str = "", q: str = "", page: int = 1) -> dict:
    c = conf(ctx)
    pre, q, num = f"{year:04d}" + (f"-{month:02d}" if month else ""), q.strip().lower()[:50], re.sub(r"\D", "", q)
    rows = [r for r in (_mine(ctx, c, **({"kind": kind} if kind in KINDS else {})) if c.get("corp") else []) if r["date"].startswith(pre)]
    if q:
        hit = lambda r: q in f"{r['seller']['name']} {r['buyer']['name']} {r['item']} {r['remark']} {r['nts']}".lower() or (len(num) >= 3 and (num in r["seller"]["num"] or num in r["buyer"]["num"]))
        rows = [r for r in rows if hit(r)]
    pages = max(1, -(-len(rows) // PER))
    page = min(max(1, page), pages)
    s = lambda k: {"n": sum(1 for r in rows if r["kind"] == k), "supply": sum(r["supply"] for r in rows if r["kind"] == k), "tax": sum(r["tax"] for r in rows if r["kind"] == k)}
    return {"total": len(rows), "page": page, "pages": pages, "sum": {k: s(k) for k in KINDS}, "rows": [_brief(r) for r in rows[(page - 1) * PER:page * PER]]}


def _invoice(ctx, iid) -> tuple:
    c, r = conf(ctx), ctx.repo.get(INV, iid)
    if not r or r["corp"] != c.get("corp") or r["test"] != bool(c.get("test")):
        raise not_found("세금계산서를 찾을 수 없습니다.")
    return c, r


def _more(r) -> dict:
    p = lambda k: {"addr": r.get(k + "Addr") or "", "biz": " / ".join(x for x in (r.get(k + "BizType"), r.get(k + "BizClass")) if x)}
    return {"seller": p("invoicer"), "buyer": p("invoicee"), "remarks": [r[k] for k in ("remark1", "remark2", "remark3") if r.get(k)],
            "pay": {n: _int(r.get(k)) for n, k in (("현금", "cash"), ("수표", "chkBill"), ("어음", "note"), ("외상미수금", "credit")) if _int(r.get(k))},
            "modify": {1: "기재사항 착오정정", 2: "공급가액 변동", 3: "환입", 4: "계약의 해제", 5: "내국신용장 사후개설", 6: "착오에 의한 이중발급"}.get(_int(r.get("modifyCode")), ""),
            "items": [{"d": _iso(x.get("purchaseDT")), "name": x.get("itemName") or "", "spec": x.get("spec") or "", "qty": str(x.get("qty") or ""), "unit": str(x.get("unitCost") or ""),
                       "supply": _int(x.get("supplyCost")), "tax": _int(x.get("tax")), "remark": x.get("remark") or ""} for x in (r.get("detailList") or [])][:99]}


def invoice(ctx, iid) -> dict:
    """상세: 품목은 처음 열 때 한 번 받아 저장한다. 못 받으면 목록 정보만 보여 준다."""
    c, r = _invoice(ctx, iid)
    note = ""
    if not r.get("detail"):
        try:
            r["detail"] = _more(_client(ctx, c).detail(r["nts"]))
            ctx.repo.update(INV, iid, {"detail": r["detail"]})
        except (PopbillError, AppError) as e:
            note = "품목 상세를 받지 못했습니다: " + e.message
    return {**{k: v for k, v in r.items() if k not in ("corp", "test")}, "note": note, "can_print": _connected(c)}


def print_url(ctx, iid) -> dict:
    c, r = _invoice(ctx, iid)
    return _popup(_ask(lambda: _client(ctx, c).print_url(r["nts"])))
