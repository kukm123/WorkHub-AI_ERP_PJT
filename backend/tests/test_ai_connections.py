"""AI 연결 설정(v4.32): 소유자가 GPT·Claude·Grok·Kimi 등 연결을 등록(키 암호화·마스킹)하고 작업별로 1개 이상 배정(순서 = 대체 순서).
- 사내 데이터를 보내는 작업은 사내 연결 또는 '사내 데이터 전송 허용' 외부 연결만
- OpenAI 호환 어댑터: Anthropic 형식(도구·도구 결과·이미지) ↔ Chat Completions 변환, 스트리밍 정규화
- 대체: 앞 연결이 실패하면 다음 연결, 답한 연결 이름이 외부 처리 안내에 표시
"""
import json

import httpx
import pytest

from app.agent import hub
from app.agent.client import AIError
from app.agent.openai_compat import OpenAICompatClient
from app.config import load_settings

OWNER = "u_owner"


def add(client, h, **kw):
    body = {"preset": "openai", "name": "GPT", "model": "gpt-6-luna", "api_key": "sk-test-ABCD1234"}
    body.update(kw)
    return client.post("/admin/ai/connections", json=body, headers=h)


def oa_reply(text="", calls=None, finish="stop"):
    msg = {"role": "assistant", "content": text or None}
    if calls:
        msg["tool_calls"] = [{"id": i, "type": "function", "function": {"name": n, "arguments": json.dumps(a, ensure_ascii=False)}} for i, n, a in calls]
    return httpx.Response(200, json={"choices": [{"message": msg, "finish_reason": finish}], "usage": {"prompt_tokens": 12, "completion_tokens": 3}})


@pytest.fixture
def mock_http(monkeypatch):
    """hub.build 이 만드는 실제 클라이언트에 가짜 HTTP 를 끼운다. handlers[호스트] = 함수(요청 → 응답)."""
    handlers, seen = {}, []
    orig = hub.build

    def handler(req):
        seen.append({"host": req.url.host, "path": req.url.path, "headers": dict(req.headers), "body": json.loads(req.content or b"{}")})
        return handlers[req.url.host](req)

    monkeypatch.setattr(hub, "build", lambda ctx, conn, key=None, transport=None: orig(ctx, conn, key, transport=httpx.MockTransport(handler)))
    return handlers, seen


def test_owner_only_and_key_is_encrypted_and_masked(client, auth, ctx):
    assert client.get("/admin/ai", headers=auth("u_fm")).status_code == 403          # 전사 관리자도 불가
    assert add(client, auth("u_jh")).status_code == 403
    h = auth(OWNER)
    r = add(client, h)
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["key_tail"] == "1234" and c["key_state"] == "set" and "sk-test" not in r.text
    raw = ctx.repo.get(hub.CONN, c["id"])
    assert raw["key_enc"] and "sk-test" not in json.dumps(raw)                         # 저장도 암호문
    assert hub.decrypt_key("test-secret", raw["key_enc"]) == "sk-test-ABCD1234"
    v = client.get("/admin/ai", headers=h)
    assert v.status_code == 200 and "sk-test" not in v.text and "key_enc" not in v.text
    logs = json.dumps(ctx.repo.find("audit"), ensure_ascii=False)
    assert "AI 연결 추가" in logs and "sk-test" not in logs
    # 키를 비우고 저장하면 기존 키 유지, 새 키는 교체
    assert client.patch(f"/admin/ai/connections/{c['id']}", json={"model": "gpt-6.1-terra", "api_key": ""}, headers=h).status_code == 400   # Luna 만(v4.54)
    assert client.patch(f"/admin/ai/connections/{c['id']}", json={"model": "gpt-6-luna", "api_key": ""}, headers=h).json()["key_tail"] == "1234"
    assert client.patch(f"/admin/ai/connections/{c['id']}", json={"api_key": "sk-new-9999"}, headers=h).json()["key_tail"] == "9999"
    # 서버 비밀값(AUTH_SECRET)이 바뀌면 키를 읽을 수 없음 → 다시 입력 안내, 작업에 쓰지 않음
    assert hub.decrypt_key("other-secret", ctx.repo.get(hub.CONN, c["id"])["key_enc"]) is None


def test_validation(client, auth):
    h = auth(OWNER)
    assert add(client, h, api_key="").json()["error"]["code"] == "ai_key"
    assert add(client, h, model="").json()["error"]["code"] == "ai_model"
    assert add(client, h, preset="nope").json()["error"]["code"] == "ai_preset"
    assert add(client, h, base_url="http://api.openai.com/v1").json()["error"]["code"] == "ai_url"   # 외부는 https 만
    r = add(client, h, preset="custom", name="사내 Ollama", model="llama3.1", api_key="", base_url="http://10.0.0.5:11434/v1")
    assert r.status_code == 200 and r.json()["external"] is False and r.json()["key_state"] == "none"
    assert client.patch("/admin/ai/connections/env", json={"on": False}, headers=h).status_code == 422


def test_routing_blocks_company_data_to_external_without_permission(client, auth, ctx):
    h = auth(OWNER)
    gpt = add(client, h).json()
    kimi = add(client, h, preset="moonshot", name="Kimi", model="kimi-k2-turbo-preview").json()
    r = client.put("/admin/ai/routing", json={"tasks": {"analysis": [gpt["id"]]}}, headers=h)
    assert r.status_code == 422 and "사내 데이터 전송 허용" in r.json()["error"]["message"]
    client.patch(f"/admin/ai/connections/{gpt['id']}", json={"company_data": True}, headers=h)
    r = client.put("/admin/ai/routing", json={"tasks": {"chat": [kimi["id"], gpt["id"]], "analysis": [gpt["id"]]}}, headers=h)
    assert r.status_code == 200 and r.json()["chat"] == [kimi["id"], gpt["id"]]
    assert [c["id"] for c in hub.chain(ctx, "chat")] == [kimi["id"], gpt["id"]]
    assert [c["id"] for c in hub.chain(ctx, "dm")] == [gpt["id"]]                          # 자동: 사내 데이터 허용된 GPT 만
    v = client.get("/admin/ai", headers=h).json()
    dm = next(t for t in v["tasks"] if t["id"] == "dm")
    assert dm["active"] == [gpt["id"]] and "사내 데이터" in dm["blocked"][kimi["id"]]
    # 연결을 끄면 작업에서 빠지고, 삭제하면 배정에서도 지워진다
    client.patch(f"/admin/ai/connections/{kimi['id']}", json={"on": False}, headers=h)
    assert [c["id"] for c in hub.chain(ctx, "chat")] == [gpt["id"]]
    assert client.delete(f"/admin/ai/connections/{kimi['id']}", headers=h).status_code == 200
    assert hub.routing(ctx)["chat"] == [gpt["id"]]


def test_no_connection_means_basic_chatbot(client, auth):
    j = client.post("/bot/message", json={"text": "퇴근할게요", "history": []}, headers=auth("u_me")).json()
    assert j["mode"] == "fallback" and j["reason"] == "disabled"
    u = client.get("/bot/usage", headers=auth("u_me"))
    if u.status_code == 200:
        assert u.json()["enabled"] is False


def test_env_key_shows_as_readonly_connection(ctx):
    import dataclasses
    ctx.settings = dataclasses.replace(ctx.settings, anthropic_api_key="sk-ant-xyz-7777", anthropic_model="claude-sonnet-5-5")
    cs = hub.connections(ctx)
    assert cs[0]["id"] == "env" and cs[0]["key_tail"] == "7777" and cs[0]["model"] == "claude-sonnet-5-5"
    assert [c["id"] for c in hub.chain(ctx, "analysis")] == ["env"]                          # 예전 설정 그대로 모든 작업에 사용


def test_config_accepts_any_model_name():
    s = load_settings({"ANTHROPIC_MODEL": "claude-sonnet-5-5", "DEV_MODE": "1"}, dotenv=False)
    assert s.anthropic_model == "claude-sonnet-5-5"
    with pytest.raises(RuntimeError):
        load_settings({"ANTHROPIC_MODEL": "a b", "DEV_MODE": "1"}, dotenv=False)


def test_failover_to_next_connection_and_notice_names_it(client, auth, ctx, mock_http):
    handlers, seen = mock_http
    h = auth(OWNER)
    grok = add(client, h, preset="xai", name="Grok", model="grok-4-fast", company_data=True).json()
    gpt = add(client, h, name="GPT", company_data=True).json()
    client.put("/admin/ai/routing", json={"tasks": {"chat": [grok["id"], gpt["id"]], "analysis": [grok["id"], gpt["id"]]}}, headers=h)
    handlers["api.x.ai"] = lambda req: httpx.Response(401, json={"error": {"message": "bad key"}})

    def openai(req):
        b = json.loads(req.content)
        sysmsg = b["messages"][0]["content"]
        if "질문 분류기" in sysmsg:
            return oa_reply("INTERNAL")
        if not any(m["role"] == "tool" for m in b["messages"]):
            return oa_reply(calls=[("c1", "analyze_data", {"op": "describe", "metric": "work_hours", "group_by": "week", "from": "2026-11-16", "to": "2026-11-22"})], finish="tool_calls")
        return oa_reply("11/16 주 평균 실근무는 약 40시간입니다.")
    handlers["api.openai.com"] = openai

    j = client.post("/bot/message", json={"text": "이번 주 전사 근무시간 평균 알려줘", "history": []}, headers=auth("u_fm")).json()
    assert j["route"] == "internal" and "40시간" in j["reply"] and j["by"] == "GPT · gpt-6-luna", j
    assert any("GPT · gpt-6-luna" in n and "외부 처리 안내" in n for n in j["notes"])
    oa = [s for s in seen if s["host"] == "api.openai.com"]
    assert oa[0]["headers"]["authorization"] == "Bearer sk-test-ABCD1234"
    assert oa[0]["body"]["max_completion_tokens"] and "max_tokens" not in oa[0]["body"]        # OpenAI 는 max_completion_tokens
    last = oa[-1]["body"]["messages"]
    assert last[-2]["role"] == "assistant" and last[-2]["tool_calls"][0]["function"]["name"] == "analyze_data"
    assert last[-1]["role"] == "tool" and last[-1]["tool_call_id"] == "c1" and "stats" in last[-1]["content"]
    assert oa[-1]["body"]["tools"][0]["type"] == "function"
    v = {c["id"]: c["usage"] for c in client.get("/admin/ai", headers=h).json()["connections"]}
    assert v[grok["id"]]["err"] >= 1 and v[gpt["id"]]["n"] >= 2 and v[gpt["id"]]["in"] >= 24


def test_connection_test_endpoint(client, auth, ctx, mock_http):
    handlers, _ = mock_http
    h = auth(OWNER)
    c = add(client, h, preset="anthropic", name="Claude", model="claude-haiku-5-5").json()
    handlers["api.anthropic.com"] = lambda req: httpx.Response(200, json={"content": [{"type": "text", "text": "OK"}], "usage": {}, "stop_reason": "end_turn"})
    r = client.post(f"/admin/ai/connections/{c['id']}/test", headers=h).json()
    assert r["ok"] and r["message"] == "OK"
    handlers["api.anthropic.com"] = lambda req: httpx.Response(404, json={"error": {"message": "model not found"}})
    r = client.post(f"/admin/ai/connections/{c['id']}/test", headers=h).json()
    assert not r["ok"] and "404" in r["message"]
    assert ctx.repo.get(hub.CONN, c["id"])["tested"]["ok"] is False


# ---------- OpenAI 호환 어댑터 단위 ----------
def _client(handler, caps=None, **kw):
    return OpenAICompatClient("k", "m", "https://x.test/v1", transport=httpx.MockTransport(handler), caps=caps or {"tools": True}, label="X", **kw)


def test_openai_adapter_converts_images_tools_and_choice():
    got = {}

    def h(req):
        got.update(json.loads(req.content))
        return oa_reply(calls=[("t1", "submit_summary", {"brief": "요약"})], finish="tool_calls")
    tool = {"name": "submit_summary", "description": "d", "input_schema": {"type": "object", "properties": {"brief": {"type": "string"}}}}
    img = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAA"}}
    r = _client(h, {"tools": True, "vision": True}).complete("sys", [{"role": "user", "content": [img, {"type": "text", "text": "읽어"}]}], [tool], 100,
                                                            tool_choice={"type": "tool", "name": "submit_summary"})
    assert r["tool"] == {"name": "submit_summary", "input": {"brief": "요약"}} and r["stop"] == "tool_use"
    assert got["messages"][0] == {"role": "system", "content": "sys"}
    assert got["messages"][1]["content"][0] == {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAA"}}
    assert got["tool_choice"] == {"type": "function", "function": {"name": "submit_summary"}} and got["max_tokens"] == 100
    with pytest.raises(AIError) as e:                       # 이미지 미지원 연결
        _client(h).complete("s", [{"role": "user", "content": [img]}])
    assert e.value.status == 400
    with pytest.raises(AIError) as e:                       # 웹 검색: Responses API 를 쓰는 연결(OpenAI)이 아니면 400
        _client(h).complete("s", [{"role": "user", "content": "a"}], [{"type": "web_search_20250305", "name": "web_search"}])
    assert e.value.status == 400


def test_openai_adapter_stream_text_tool_and_usage():
    chunks = [{"choices": [{"delta": {"content": "안녕"}}]}, {"choices": [{"delta": {"content": "하세요"}}]},
              {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "propose_command", "arguments": "{\"command\":"}}]}}]},
              {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": "\"/퇴근\",\"summary\":\"퇴근\"}"}}]}, "finish_reason": "tool_calls"}]},
              {"choices": [], "usage": {"prompt_tokens": 40, "completion_tokens": 9}}]
    body = "".join(f"data: {json.dumps(c, ensure_ascii=False)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    seen = {}

    def h(req):
        seen.update(json.loads(req.content))
        return httpx.Response(200, content=body.encode(), headers={"content-type": "text/event-stream"})
    ev = list(_client(h).stream("s", [{"role": "user", "content": "퇴근"}]))
    assert "".join(e["text"] for e in ev if e["type"] == "text") == "안녕하세요"
    assert {"type": "tool", "id": "c1", "name": "propose_command", "input": {"command": "/퇴근", "summary": "퇴근"}} in ev
    assert ev[-1] == {"type": "usage", "in": 40, "out": 9} and seen["stream"] and seen["stream_options"] == {"include_usage": True}
    seen.clear()
    list(_client(h, stream_usage=False).stream("s", [{"role": "user", "content": "x"}]))
    assert "stream_options" not in seen                     # 사용량 옵션을 모르는 서버(Kimi·사내)에는 보내지 않는다


def test_stream_failover_only_before_first_event(ctx):
    class Bad:
        def stream(self, *a, **k):
            raise AIError("down", 500)
            yield

    class Good:
        def stream(self, *a, **k):
            yield {"type": "text", "text": "ok"}
            yield {"type": "usage", "in": 1, "out": 1}
    conns = [{"id": "a", "name": "A", "model": "m"}, {"id": "b", "name": "B", "model": "m"}]
    clients = {"a": Bad(), "b": Good()}
    r = hub.Routed(ctx, "chat", conns)
    r._clients = lambda: ((c, clients[c["id"]]) for c in conns)
    assert [e["type"] for e in r.stream("s", [])] == ["text", "usage"] and r.used["id"] == "b"


def test_openai_preset_defaults_to_gpt6_luna_and_reasoning_token_floor():
    assert hub.PRESETS["openai"]["models"][0] == "gpt-6-luna"
    c = OpenAICompatClient("k", "gpt-6-luna", "https://api.openai.com/v1", token_param="max_completion_tokens")
    assert c._body("s", [{"role": "user", "content": "hi"}], None, 16)["max_completion_tokens"] == 2048
    assert c._body("s", [{"role": "user", "content": "hi"}], None, 4000)["max_completion_tokens"] == 4000
    k = OpenAICompatClient("k", "llama3.1", "http://localhost:11434/v1")
    assert k._body("s", [{"role": "user", "content": "hi"}], None, 16)["max_tokens"] == 16


# ---------- GPT 웹 검색: Responses API (v4.38) ----------
def _sse(events):
    return httpx.Response(200, headers={"content-type": "text/event-stream"},
                          content="".join(f"event: {e['type']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n" for e in events).encode())


WEB_EVENTS = [
    {"type": "response.output_item.added", "item": {"type": "web_search_call", "status": "in_progress"}},
    {"type": "response.output_item.done", "item": {"type": "web_search_call", "status": "completed", "action": {"type": "search", "query": "서울 날씨 오늘"}}},
    {"type": "response.output_text.delta", "delta": "오늘 서울은 "},
    {"type": "response.output_text.annotation.added", "annotation": {"type": "url_citation", "url": "https://weather.example/seoul", "title": "서울 날씨"}},
    {"type": "response.output_text.annotation.added", "annotation": {"type": "url_citation", "url": "https://weather.example/seoul", "title": "서울 날씨"}},
    {"type": "response.output_text.delta", "delta": "맑습니다."},
    {"type": "response.completed", "response": {"status": "completed", "usage": {"input_tokens": 900, "output_tokens": 120}}},
]


def test_openai_web_search_uses_responses_api():
    got = []

    def h(req):
        got.append((req.url.path, json.loads(req.content)))
        return _sse(WEB_EVENTS)
    c = _client(h, {"tools": True, "web": True}, web_api="responses", token_param="max_completion_tokens")
    web = [{"type": "web_search_20250305", "name": "web_search", "max_uses": 4}]
    evs = list(c.stream("sys", [{"role": "user", "content": "이전 질문"}, {"role": "assistant", "content": [{"type": "text", "text": "이전 답"}]},
                                {"role": "user", "content": "서울 날씨"}], web, 2500, tool_choice={"type": "any"}))
    path, body = got[0]
    assert path == "/v1/responses" and body["tools"] == [{"type": "web_search"}] and body["tool_choice"] == "required"
    assert body["instructions"] == "sys" and body["max_output_tokens"] == 2500 and body["stream"] is True
    assert body["input"][1] == {"role": "assistant", "content": [{"type": "output_text", "text": "이전 답"}]}
    assert [e["type"] for e in evs] == ["search", "text", "sources", "text", "stop", "usage"]          # 출처는 같은 주소 한 번만
    assert evs[0]["query"] == "서울 날씨 오늘" and evs[2]["items"] == [{"title": "서울 날씨", "url": "https://weather.example/seoul"}]
    assert evs[-1] == {"type": "usage", "in": 900, "out": 120} and evs[-2]["reason"] == "end_turn"
    r = c.complete("sys", [{"role": "user", "content": "서울 날씨"}], web, 16)                     # 한 번에 받기도 같은 경로, 한도 최소 2048
    assert r["text"] == "오늘 서울은 맑습니다." and got[-1][1]["max_output_tokens"] == 2048
    no_web = _client(h, {"tools": True, "web": False}, web_api="responses")                         # 소유자가 웹 검색을 끈 연결
    with pytest.raises(AIError) as e:
        list(no_web.stream("s", [{"role": "user", "content": "a"}], web))
    assert e.value.status == 400


def test_openai_web_search_rejected_raises_400_for_fallback():
    c = _client(lambda req: httpx.Response(400, json={"error": {"message": "tool web_search is not supported"}}), {"web": True}, web_api="responses")
    with pytest.raises(AIError) as e:
        list(c.stream("s", [{"role": "user", "content": "a"}], [{"type": "web_search_20250305", "name": "web_search"}]))
    assert e.value.status == 400 and "웹 검색" in str(e.value)


def test_gpt_connection_answers_general_question_with_web_search(client, auth, ctx, mock_http):
    handlers, seen = mock_http
    h = auth(OWNER)
    gpt = add(client, h, name="GPT", model="gpt-6-luna").json()
    assert gpt["caps"]["web"] is True                                                     # OpenAI 는 웹 검색 기본 켬
    v = client.get("/admin/ai", headers=h).json()
    assert gpt["id"] in next(t for t in v["tasks"] if t["id"] == "web")["active"]

    def openai(req):
        if req.url.path.endswith("/responses"):
            return _sse(WEB_EVENTS)
        return oa_reply("GENERAL")                                                        # 질문 분류
    handlers["api.openai.com"] = openai
    j = client.post("/bot/message", json={"text": "오늘 서울 날씨 어때?", "history": []}, headers=auth("u_me")).json()
    assert j["route"] == "general" and j["reply"] == "오늘 서울은 맑습니다.", j
    assert j["searches"] == ["서울 날씨 오늘"] and j["sources"] == [{"title": "서울 날씨", "url": "https://weather.example/seoul"}]
    assert j["by"] == "GPT · gpt-6-luna" and not any("웹 검색을 사용할 수 없어" in n for n in j["notes"])
    resp = [s for s in seen if s["path"].endswith("/responses")]
    assert resp and resp[0]["body"]["tools"] == [{"type": "web_search", "user_location": {"type": "approximate", "country": "KR", "timezone": "Asia/Seoul"}, "search_context_size": "low"}]   # 한국 기준 검색(좌표 없음), 검색 본문 적게
    for secret in ("김서연", "E-0021"):
        assert secret not in json.dumps(resp[0]["body"], ensure_ascii=False)              # 일반 질문에는 회사·개인 정보 없음


def test_old_openai_connection_gets_web_search_until_owner_decides(client, auth, ctx):
    h = auth(OWNER)
    gpt = add(client, h).json()
    ctx.repo.update(hub.CONN, gpt["id"], {"caps": {**gpt["caps"], "web": False}, "web_set": None})    # v4.38 이전 저장 모양
    conn = next(c for c in client.get("/admin/ai", headers=h).json()["connections"] if c["id"] == gpt["id"])
    assert conn["caps"]["web"] is True
    client.patch(f"/admin/ai/connections/{gpt['id']}", json={"caps": {**gpt["caps"], "web": False}}, headers=h)   # 소유자가 끔 → 존중
    conn = next(c for c in client.get("/admin/ai", headers=h).json()["connections"] if c["id"] == gpt["id"])
    assert conn["caps"]["web"] is False
    grok = add(client, h, preset="xai", name="Grok", model="grok-4-fast", caps={"web": True, "tools": True}).json()
    assert grok["caps"]["web"] is False                                                   # 그 밖의 제공사는 웹 검색 잠금 유지


def test_auto_order_luna_first_then_haiku(client, auth, ctx):
    import dataclasses
    ctx.settings = dataclasses.replace(ctx.settings, anthropic_api_key="sk-ant-env-0000", anthropic_model="claude-haiku-5-5")   # 환경변수 하이쿠(표 맨 위)
    h = auth(OWNER)
    grok = add(client, h, preset="xai", name="Grok", model="grok-4-fast", company_data=True).json()
    ctx.clock.set("2026-11-27T09:01:00+09:00")                                                       # 표 순서 = 만든 시각
    son = add(client, h, preset="anthropic", name="Sonnet", model="claude-sonnet-5-5", api_key="sk-ant-s-1111", company_data=True).json()
    ctx.clock.set("2026-11-27T09:02:00+09:00")
    luna = add(client, h, name="Luna", model="gpt-6-luna", company_data=True).json()                 # 가장 나중에 추가해도 1순위
    order = [c["id"] for c in hub.chain(ctx, "chat")]
    assert order == [luna["id"], "env", grok["id"], son["id"]], order                              # Luna → Haiku → 나머지 표 순서
    v = client.get("/admin/ai", headers=h).json()
    assert next(t for t in v["tasks"] if t["id"] == "web")["active"][:2] == [luna["id"], "env"]      # 화면의 '자동'도 같은 순서
    client.put("/admin/ai/routing", json={"tasks": {"chat": [grok["id"], luna["id"]]}}, headers=h)    # 직접 지정하면 그 순서 그대로
    assert [c["id"] for c in hub.chain(ctx, "chat")] == [grok["id"], luna["id"]]
    client.patch(f"/admin/ai/connections/{luna['id']}", json={"on": False}, headers=h)               # Luna 를 끄면 자동은 Haiku 부터
    assert [c["id"] for c in hub.chain(ctx, "summary")][0] == "env"


def test_openai_limited_to_luna_and_web_search_call_cap():
    """v4.54: OpenAI 는 GPT-6 Luna 만(저장·호출 모두 막음) · Responses 웹 검색 호출 수 상한(max_tool_calls = max_uses)."""
    from app.agent.tools import WEB_TOOL, WEB_TOOL_DEEP
    assert hub.PRESETS["openai"]["models"] == ["gpt-6-luna"]
    assert hub.model_blocked("openai", "gpt-6.2-sol") and hub.model_blocked("openai", "gpt-6.1-terra") and not hub.model_blocked("openai", "gpt-6-luna")
    assert not hub.model_blocked("anthropic", "claude-haiku-5-5")
    c = OpenAICompatClient("k", "gpt-6-luna", "https://api.openai.com/v1", token_param="max_completion_tokens", web_api="responses")
    msgs = [{"role": "user", "content": "hi"}]
    assert c._web_body("s", msgs, [WEB_TOOL], 600, None)["max_tool_calls"] == 1
    assert c._web_body("s", msgs, [WEB_TOOL_DEEP], 600, None)["max_tool_calls"] == 4


def test_reasoning_model_tools_retry_with_reasoning_none_v475():
    """v4.75: gpt-6-luna 는 Chat Completions 에서 함수 도구 + 기본 추론을 함께 못 쓴다(운영 400, 매번 기본 응답으로 떨어짐).
    그 400 을 받으면 reasoning_effort='none' 으로 한 번 다시 보내고, 같은 주소·모델은 다음부터 처음부터 붙인다."""
    from app.agent import openai_compat as O
    O._NO_REASON.clear()
    seen = []
    err = {"error": {"message": "Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. "
                                "To use function tools, use /v1/responses or set reasoning_effort to 'none'.", "param": "reasoning_effort"}}

    def handler(req):
        b = json.loads(req.content)
        seen.append(b.get("reasoning_effort"))
        if b.get("tools") and b.get("reasoning_effort") != "none":
            return httpx.Response(400, json=err)
        if b.get("stream"):
            sse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
            return httpx.Response(200, content=sse.encode(), headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}], "usage": {}})

    c = OpenAICompatClient("k", "gpt-6-luna", "https://api.openai.com/v1", transport=httpx.MockTransport(handler))
    tools = [{"name": "t", "input_schema": {"type": "object", "properties": {}}}]
    assert [e["type"] for e in c.stream("s", [{"role": "user", "content": "x"}], tools)][0] == "text"
    assert seen == [None, "none"]
    assert c.complete("s", [{"role": "user", "content": "x"}], tools)["text"] == "ok"
    assert seen[-1] == "none" and len(seen) == 3                       # 두 번째부터는 처음부터 none
    assert c.complete("s", [{"role": "user", "content": "x"}])["text"] == "ok" and seen[-1] is None   # 도구 없으면 안 붙임
    O._NO_REASON.clear()
