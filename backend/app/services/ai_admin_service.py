"""[설정 > AI·MCP 연결 > AI 연결] (소유자 전용): 외부·사내 LLM 연결 추가·변경·삭제·연결 테스트, 작업별 배정(1개 이상, 순서 = 대체 순서).
- API 키는 서버에서 암호화해 저장하고 응답에는 끝 4자리만 낸다. 감사 로그에도 키를 남기지 않는다.
구현 시점: v4.32 (AI 연결 설정)
"""
import time
from urllib.parse import urlparse

from app.agent import hub
from app.agent.client import AIError
from app.audit import record
from app.errors import bad_request, not_found, unprocessable

NAME_MAX = 40


def _pub(ctx, c: dict) -> dict:
    key = hub.key_of(ctx, c)
    return {"id": c["id"], "name": c.get("name", ""), "preset": c.get("preset"), "base_url": c.get("base_url", ""), "model": c.get("model", ""),
            "caps": c.get("caps") or {}, "external": bool(c.get("external", True)), "company_data": bool(c.get("company_data")),
            "on": bool(c.get("on", True)), "env": bool(c.get("env")), "key_tail": c.get("key_tail", ""),
            "key_state": "bad" if key is None else ("set" if key else "none"), "label": hub.label(c),
            "tested": c.get("tested"), "created": c.get("created", "")}


def view(ctx) -> dict:
    conns = hub.connections(ctx)
    day = ctx.clock.today()
    use = {c["id"]: ctx.repo.get(hub.USAGE, f"{c['id']}_{day}") or {} for c in conns}
    tasks = []
    for t in hub.TASKS:
        active = hub.chain(ctx, t["id"])
        tasks.append({**t, "active": [c["id"] for c in active],
                      "blocked": {c["id"]: p for c in conns if (p := hub.problem(ctx, c, t["id"]))}})
    return {"presets": {k: {kk: v for kk, v in p.items()} for k, p in hub.PRESETS.items()},
            "caps": hub.CAP_NAMES, "tasks": tasks, "routing": hub.routing(ctx),
            "connections": [{**_pub(ctx, c), "usage": {k: use[c["id"]].get(k, 0) for k in ("n", "in", "out", "err")}} for c in conns]}


def _url(raw: str, preset: str) -> str:
    u = (raw or "").strip().rstrip("/")
    p = urlparse(u)
    if p.scheme not in ("https", "http") or not p.netloc:
        raise bad_request("API 주소(Base URL)는 https:// 로 시작하는 주소여야 합니다.", "ai_url")
    if p.scheme == "http" and preset != "custom":
        raise bad_request("외부 제공사 주소는 https:// 만 쓸 수 있습니다(http 는 사내·기타 연결만).", "ai_url")
    return u


def _fields(ctx, b: dict, cur: dict | None) -> dict:
    preset = (b.get("preset") if cur is None else cur.get("preset")) or ""
    if preset not in hub.PRESETS:
        raise bad_request("제공사를 고르세요.", "ai_preset")
    p = hub.PRESETS[preset]
    out = {}
    if cur is None or "name" in b:
        name = str(b.get("name") or p["name"]).strip()
        if not (1 <= len(name) <= NAME_MAX):
            raise bad_request(f"연결 이름은 1~{NAME_MAX}자로 적으세요.", "ai_name")
        out["name"] = name
    if cur is None or "model" in b:
        model = str(b.get("model") or "").strip()
        if not model or len(model) > 80 or any(ch.isspace() for ch in model):
            raise bad_request("모델 이름을 정확히 적으세요(예: " + (", ".join(p["models"][:2]) or "llama3.1") + ").", "ai_model")
        if hub.model_blocked(preset, model):
            raise bad_request("OpenAI 연결은 비용 관리를 위해 GPT-6 Luna(gpt-6-luna)만 쓸 수 있습니다.", "ai_model_blocked")
        out["model"] = model
    if cur is None or "base_url" in b:
        out["base_url"] = _url(b.get("base_url") or p["base_url"], preset)
    if cur is None or "caps" in b:
        caps = b.get("caps") if isinstance(b.get("caps"), dict) else p["caps"]
        out["caps"] = {k: bool(caps.get(k)) for k in hub.CAP_NAMES}
        if p.get("web_api"):
            out["web_set"] = True                 # 소유자가 웹 검색 여부를 직접 정함(이전 연결 자동 켜기 대상 아님)
        if p["kind"] != "anthropic" and not p.get("web_api"):
            out["caps"]["web"] = False            # 웹 검색은 Claude(서버 도구)·OpenAI(Responses API web_search)만 지원
    for k, default in (("external", p["external"]), ("company_data", False), ("on", True)):
        if cur is None or k in b:
            out[k] = bool(b.get(k, default))
    if "api_key" in b and str(b.get("api_key") or "").strip():
        key = str(b["api_key"]).strip()
        if len(key) > 400 or any(ch.isspace() for ch in key):
            raise bad_request("API 키 형식이 올바르지 않습니다.", "ai_key")
        out["key_enc"] = hub.encrypt_key(ctx.settings.auth_secret, key)
        out["key_tail"] = key[-4:]
    elif cur is None and not p.get("key_optional"):
        raise bad_request("API 키를 입력하세요.", "ai_key")
    return out


def create(ctx, actor, b: dict) -> dict:
    d = _fields(ctx, b, None)
    d.update(id=ctx.repo.new_id(hub.CONN, email=actor.get("email") or actor["id"]), preset=b.get("preset"), ver=1, created=ctx.clock.now().isoformat(timespec="seconds"), by=actor["id"])
    ctx.repo.put(hub.CONN, d["id"], d)
    record(ctx, actor, "AI 연결 추가", None, f"{hub.label(d)} · {'외부' if d['external'] else '사내'}" + (" · 사내 데이터 허용" if d["company_data"] else ""))
    return _pub(ctx, d)


def _get(ctx, cid):
    if cid == "env":
        raise unprocessable("환경변수 연결은 화면에서 바꿀 수 없습니다(서버 환경변수 ANTHROPIC_API_KEY).", "ai_env")
    c = ctx.repo.get(hub.CONN, cid)
    if not c:
        raise not_found("AI 연결을 찾을 수 없습니다.")
    return c


def update(ctx, actor, cid, b: dict) -> dict:
    cur = _get(ctx, cid)
    d = _fields(ctx, b, cur)
    d["ver"] = int(cur.get("ver", 0)) + 1
    if any(k in d for k in ("key_enc", "model", "base_url")):
        d["tested"] = None
    c = ctx.repo.update(hub.CONN, cid, d)
    what = [k for k in ("name", "model", "base_url", "caps", "external", "company_data", "on") if k in d and d[k] != cur.get(k)]
    if "key_enc" in d:
        what.append("API 키 변경")
    record(ctx, actor, "AI 연결 변경", None, f"{hub.label(c)} · {', '.join(what) or '변경 없음'}")
    return _pub(ctx, c)


def delete(ctx, actor, cid) -> None:
    c = _get(ctx, cid)
    ctx.repo.delete(hub.CONN, cid)
    r = hub.routing(ctx)
    if any(cid in ids for ids in r.values()):
        ctx.repo.put(hub.CONF, hub.CONF_ID, {"tasks": {t: [i for i in ids if i != cid] for t, ids in r.items()}})
    record(ctx, actor, "AI 연결 삭제", None, hub.label(c))


def set_routing(ctx, actor, b: dict) -> dict:
    tasks = b.get("tasks") if isinstance(b.get("tasks"), dict) else None
    if tasks is None:
        raise bad_request("작업 배정 형식이 올바르지 않습니다.")
    conns = {c["id"]: c for c in hub.connections(ctx)}
    cur = hub.routing(ctx)
    out = dict(cur)
    for t, ids in tasks.items():
        if t not in hub.TASK:
            raise bad_request(f"알 수 없는 작업: {t}")
        if not isinstance(ids, list) or len(ids) > 6:
            raise bad_request("작업 하나에 연결은 6개까지 배정할 수 있습니다.")
        clean = []
        for i in ids:
            if i not in conns:
                raise bad_request("없는 연결이 배정되었습니다. 화면을 새로 고치세요.", "ai_conn")
            p = hub.problem(ctx, conns[i], t)
            if p:
                raise unprocessable(f"'{hub.TASK[t]['name']}'에 '{conns[i].get('name')}' 연결을 쓸 수 없습니다: {p}.", "ai_route")
            if i not in clean:
                clean.append(i)
        out[t] = clean
    ctx.repo.put(hub.CONF, hub.CONF_ID, {"tasks": out})
    changed = [hub.TASK[t]["name"] + "=" + ("→".join(conns[i].get("name", i) for i in out[t]) or "자동") for t in out if out[t] != cur.get(t)]
    record(ctx, actor, "AI 작업 배정", None, "; ".join(changed) or "변경 없음")
    return hub.routing(ctx)


def test(ctx, actor, cid, transport=None) -> dict:
    """짧은 호출 1회로 키·주소·모델을 확인한다(사내 데이터는 보내지 않는다). 결과는 연결에 기록."""
    conns = {c["id"]: c for c in hub.connections(ctx)}
    c = conns.get(cid)
    if not c:
        raise not_found("AI 연결을 찾을 수 없습니다.")
    key = hub.key_of(ctx, c)
    if key is None:
        raise unprocessable("저장된 API 키를 읽을 수 없습니다(서버 비밀값이 바뀜). 키를 다시 입력하세요.", "ai_key")
    t0 = time.monotonic()
    try:
        cl = hub.build(ctx, c, key, transport=transport)
        r = cl.complete("Reply with the single word OK.", [{"role": "user", "content": "ping"}], None, 16)
        ok, msg = True, (r.get("text") or "")[:40] or "(빈 응답)"
    except (AIError, ValueError) as e:
        ok, msg = False, str(e)[:160]
    ms = int((time.monotonic() - t0) * 1000)
    res = {"ok": ok, "ms": ms, "message": msg, "at": ctx.clock.now().isoformat(timespec="seconds")}
    if not c.get("env"):
        ctx.repo.update(hub.CONN, cid, {"tested": res})
    record(ctx, actor, "AI 연결 테스트", None, f"{hub.label(c)} · {'성공' if ok else '실패'} {ms}ms")
    return res
