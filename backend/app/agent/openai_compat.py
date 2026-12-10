"""OpenAI 호환 Chat Completions API 호출 래퍼(httpx 직접 호출). OpenAI GPT · xAI Grok · Moonshot Kimi · DeepSeek ·
Google Gemini(OpenAI 호환 주소) · 사내 서버(Ollama·vLLM 등)를 같은 코드로 부른다.
- 서비스 코드는 Anthropic 형식(system, messages[블록], tools[input_schema], tool_choice)으로 부른다. 여기서 OpenAI 형식으로 바꿔 보내고,
  결과는 ClaudeClient 와 같은 모양({"text","tool","tool_uses","blocks","usage","stop"} / 스트리밍 이벤트)으로 돌려준다.
- 웹 검색: OpenAI(프리셋 web_api="responses")는 웹 검색 요청만 Responses API(/responses, web_search 도구)로 보내고
  검색어·출처(url_citation)를 ClaudeClient 와 같은 search·sources 이벤트로 돌려준다(v4.38). 그 밖의 연결은 400 AIError
  → 호출한 쪽이 다음 연결로 넘기거나 검색 없이 답한다.
- PDF 입력은 caps.pdf 가 켜진 연결(OpenAI)에서만 보낸다. 이미지는 caps.vision 이 켜져 있어야 한다.
구현 시점: v4.32 (AI 연결 설정)
"""
import json

import httpx

from app.agent.client import AIError


def _err(raw) -> str:
    try:
        e = json.loads(raw).get("error")
        return (e.get("message") if isinstance(e, dict) else str(e or ""))[:160]
    except (ValueError, AttributeError):
        return ""


# v4.75: 추론 모델(예: gpt-6-luna)은 Chat Completions 에서 함수 도구와 기본 추론을 함께 못 쓴다(400 "set reasoning_effort to 'none'").
# 그 오류를 한 번 받으면 reasoning_effort="none" 을 붙여 바로 다시 보내고, 같은 주소·모델은 이후 처음부터 붙인다(서버가 살아 있는 동안).
_NO_REASON: set = set()


class _NeedNone(Exception):
    """스트림 시작 전에 받은 '도구 + 추론 불가' 400 — reasoning_effort=none 으로 다시 보낸다."""


def _needs_none(raw) -> bool:
    try:
        e = json.loads(raw).get("error") or {}
        m = str(e.get("message") or "") + " " + str(e.get("param") or "")
    except (ValueError, AttributeError):
        return False
    return "reasoning_effort" in m and ("tool" in m.lower() or "none" in m)


class OpenAICompatClient:
    kind = "openai"

    def __init__(self, api_key: str, model: str, base_url: str, timeout: float = 30.0, transport=None, caps: dict | None = None,
                 label: str = "OpenAI 호환", token_param: str = "max_tokens", stream_usage: bool = True, web_api: str | None = None):
        if not (model or "").strip():
            raise ValueError("모델 이름이 필요합니다.")
        self._key = api_key
        self.model = model.strip()
        self._url = base_url.rstrip("/") + "/chat/completions"
        self._resp_url = base_url.rstrip("/") + "/responses"
        self._web_api = web_api                  # "responses" 면 웹 검색 요청을 Responses API 로
        self.caps = caps or {}
        self.label = label
        self._tok = token_param
        self._stream_usage = stream_usage
        self._http = httpx.Client(timeout=timeout, transport=transport)

    def __repr__(self):
        return f"<OpenAICompatClient {self.label} {self.model}>"

    def _headers(self):
        h = {"content-type": "application/json"}
        if self._key:
            h["authorization"] = f"Bearer {self._key}"
        return h

    # ---------- Anthropic 형식 → OpenAI 형식 ----------
    def _part(self, b: dict):
        t = b.get("type")
        if t == "text":
            return {"type": "text", "text": b.get("text", "")}
        src = b.get("source") or {}
        if t == "image":
            if not self.caps.get("vision"):
                raise AIError(f"이 연결({self.label})은 이미지 입력을 지원하지 않습니다.", 400)
            return {"type": "image_url", "image_url": {"url": f"data:{src.get('media_type')};base64,{src.get('data', '')}"}}
        if t == "document":
            if not self.caps.get("pdf"):
                raise AIError(f"이 연결({self.label})은 PDF 입력을 지원하지 않습니다.", 400)
            return {"type": "file", "file": {"filename": "document.pdf", "file_data": f"data:{src.get('media_type')};base64,{src.get('data', '')}"}}
        return None

    def _messages(self, system: str, messages: list) -> list:
        out = [{"role": "system", "content": system}] if system else []
        for m in messages:
            role, c = m.get("role"), m.get("content")
            if isinstance(c, str):
                out.append({"role": role, "content": c})
                continue
            if role == "assistant":                         # 텍스트 + 도구 호출 블록 → content + tool_calls
                text = "".join(b.get("text", "") for b in c if b.get("type") == "text")
                calls = [{"id": b.get("id"), "type": "function",
                          "function": {"name": b.get("name"), "arguments": json.dumps(b.get("input") or {}, ensure_ascii=False)}}
                         for b in c if b.get("type") == "tool_use"]
                msg = {"role": "assistant", "content": text or None}
                if calls:
                    msg["tool_calls"] = calls
                out.append(msg)
                continue
            results = [b for b in c if b.get("type") == "tool_result"]
            for b in results:                                # 도구 결과 → role=tool 메시지
                content = b.get("content")
                if isinstance(content, list):
                    content = "".join(x.get("text", "") for x in content if isinstance(x, dict))
                out.append({"role": "tool", "tool_call_id": b.get("tool_use_id"), "content": str(content or "")})
            parts = [p for p in (self._part(b) for b in c if b.get("type") != "tool_result") if p]
            if parts:
                only_text = all(p["type"] == "text" for p in parts)
                out.append({"role": role, "content": "\n".join(p["text"] for p in parts) if only_text else parts})
        return out

    def _web_ok(self, tools) -> bool:
        """이 요청이 웹 검색 요청이고, 이 연결이 Responses API 웹 검색을 쓸 수 있으면 True."""
        if not any(t.get("type", "").startswith("web_search") for t in tools or []):
            return False
        if self._web_api != "responses" or not self.caps.get("web"):
            raise AIError(f"이 연결({self.label})은 웹 검색을 지원하지 않습니다.", 400)
        return True

    def _tools(self, tools):
        out = []
        for t in tools or []:
            if t.get("type", "").startswith("web_search"):
                raise AIError(f"이 연결({self.label})은 웹 검색을 지원하지 않습니다.", 400)
            out.append({"type": "function", "function": {"name": t["name"], "description": t.get("description", ""),
                                                         "parameters": t.get("input_schema") or {"type": "object", "properties": {}}}})
        return out

    @staticmethod
    def _choice(tc):
        if not tc:
            return None
        k = tc.get("type")
        return {"any": "required", "auto": "auto", "none": "none"}.get(k) or (
            {"type": "function", "function": {"name": tc.get("name")}} if k == "tool" else None)

    def _body(self, system, messages, tools, max_tokens, stream=False, tool_choice=None):
        if self._tok == "max_completion_tokens":
            max_tokens = max(max_tokens, 2048)      # 추론(reasoning) 모델은 생각 토큰도 이 한도에 포함 → 너무 작으면 빈 응답
        body = {"model": self.model, "messages": self._messages(system, messages), self._tok: max_tokens}
        ts = self._tools(tools)
        if ts:
            body["tools"] = ts
            ch = self._choice(tool_choice)
            if ch:
                body["tool_choice"] = ch
            if (self._url, self.model) in _NO_REASON:
                body["reasoning_effort"] = "none"
        if stream:
            body["stream"] = True
            if self._stream_usage:
                body["stream_options"] = {"include_usage": True}
        return body

    @staticmethod
    def _stop(reason):
        return {"length": "max_tokens", "tool_calls": "tool_use", "stop": "end_turn", "content_filter": "refusal"}.get(reason, reason)

    @staticmethod
    def _args(raw):
        try:
            v = json.loads(raw or "{}")
            return v if isinstance(v, dict) else {}
        except ValueError:
            return {}

    # ---------- 호출 ----------
    def complete(self, system: str, messages: list, tools: list | None = None, max_tokens: int = 600, tool_choice=None, timeout: float | None = None) -> dict:
        if self._web_ok(tools):                      # 웹 검색 + 한 번에 받기: 스트림을 모아서 돌려준다
            text, uses, stop, tok = [], [], None, {"input_tokens": 0, "output_tokens": 0}
            for ev in self._stream_web(system, messages, tools, max_tokens, tool_choice):
                if ev["type"] == "text":
                    text.append(ev["text"])
                elif ev["type"] == "stop":
                    stop = ev["reason"]
                elif ev["type"] == "usage":
                    tok = {"input_tokens": ev["in"], "output_tokens": ev["out"]}
            t = "".join(text).strip()
            return {"text": t, "tool": None, "tool_uses": uses, "blocks": [{"type": "text", "text": t}] if t else [], "usage": tok, "stop": stop}
        for attempt in (0, 1):
            body = self._body(system, messages, tools, max_tokens, tool_choice=tool_choice)
            try:
                kw = {"timeout": timeout} if timeout else {}
                r = self._http.post(self._url, json=body, headers=self._headers(), **kw)
            except httpx.HTTPError as e:
                raise AIError(f"{self.label} 서버에 연결하지 못했습니다.") from e
            if attempt == 0 and r.status_code == 400 and "reasoning_effort" not in body and _needs_none(r.content):
                _NO_REASON.add((self._url, self.model))
                continue
            break
        if r.status_code != 200:
            raise AIError(f"{self.label} 호출 실패({r.status_code}) {_err(r.content)}".strip(), r.status_code)
        try:
            data = r.json()
            ch = (data.get("choices") or [{}])[0]
            msg = ch.get("message") or {}
            text = msg.get("content") or ""
            if isinstance(text, list):
                text = "".join(x.get("text", "") for x in text if isinstance(x, dict))
            uses = [{"id": c.get("id"), "name": (c.get("function") or {}).get("name"), "input": self._args((c.get("function") or {}).get("arguments"))}
                    for c in msg.get("tool_calls") or []]
            blocks = ([{"type": "text", "text": text}] if text else []) + [{"type": "tool_use", **u} for u in uses]
            u = data.get("usage") or {}
            return {"text": text.strip(), "tool": ({"name": uses[0]["name"], "input": uses[0]["input"]} if uses else None),
                    "tool_uses": uses, "blocks": blocks,
                    "usage": {"input_tokens": int(u.get("prompt_tokens", 0) or 0), "output_tokens": int(u.get("completion_tokens", 0) or 0)},
                    "stop": self._stop(ch.get("finish_reason"))}
        except (ValueError, AttributeError, TypeError) as e:
            raise AIError(f"{self.label} 응답을 해석하지 못했습니다.") from e

    def stream(self, system: str, messages: list, tools: list | None = None, max_tokens: int = 600, tool_choice=None):
        """ClaudeClient.stream 과 같은 이벤트: text · tool · stop · usage(마지막). 웹 검색은 Responses API 경로(search·sources 포함)."""
        if self._web_ok(tools):
            yield from self._stream_web(system, messages, tools, max_tokens, tool_choice)
            return
        try:
            yield from self._stream_cc(system, messages, tools, max_tokens, tool_choice)
        except _NeedNone:
            yield from self._stream_cc(system, messages, tools, max_tokens, tool_choice)

    def _stream_cc(self, system, messages, tools, max_tokens, tool_choice):
        body = self._body(system, messages, tools, max_tokens, True, tool_choice)
        try:
            with self._http.stream("POST", self._url, json=body, headers=self._headers(), timeout=httpx.Timeout(90.0, connect=10.0)) as r:
                if r.status_code != 200:
                    raw = r.read()
                    if r.status_code == 400 and "reasoning_effort" not in body and _needs_none(raw):
                        _NO_REASON.add((self._url, self.model))
                        raise _NeedNone()                           # 아직 아무것도 내보내지 않았으니 처음부터 다시
                    raise AIError(f"{self.label} 호출 실패({r.status_code}) {_err(raw)}".strip(), r.status_code)
                calls, tok_in, tok_out, stop = {}, 0, 0, None
                for line in r.iter_lines():
                    if not line.startswith("data:"):
                        continue
                    raw = line[5:].strip()
                    if raw == "[DONE]":
                        break
                    try:
                        d = json.loads(raw)
                    except ValueError:
                        continue
                    if d.get("error"):
                        raise AIError(f"{self.label} 응답 중 오류: " + _err(raw))
                    u = d.get("usage") or {}
                    if u:
                        tok_in = max(tok_in, int(u.get("prompt_tokens", 0) or 0))
                        tok_out = max(tok_out, int(u.get("completion_tokens", 0) or 0))
                    for ch in d.get("choices") or []:
                        dl = ch.get("delta") or {}
                        if dl.get("content"):
                            yield {"type": "text", "text": dl["content"]}
                        for tc in dl.get("tool_calls") or []:
                            c = calls.setdefault(tc.get("index", 0), {"id": None, "name": "", "args": []})
                            c["id"] = tc.get("id") or c["id"]
                            f = tc.get("function") or {}
                            c["name"] = f.get("name") or c["name"]
                            c["args"].append(f.get("arguments") or "")
                        if ch.get("finish_reason"):
                            stop = self._stop(ch["finish_reason"])
                for i in sorted(calls):
                    yield {"type": "tool", "id": calls[i]["id"], "name": calls[i]["name"], "input": self._args("".join(calls[i]["args"]))}
                if stop:
                    yield {"type": "stop", "reason": stop}
                yield {"type": "usage", "in": tok_in, "out": tok_out}
        except httpx.HTTPError as e:
            raise AIError(f"{self.label} 서버와의 연결이 끊어졌습니다.") from e

    # ---------- 웹 검색: Responses API (OpenAI) ----------
    def _input(self, messages: list) -> list:
        """대화 기록(텍스트·이미지) → Responses input. 도구 호출 기록은 일반 질문 대화에 없으므로 텍스트만 옮긴다."""
        out = []
        for m in messages:
            role, c = m.get("role"), m.get("content")
            if isinstance(c, str):
                out.append({"role": role, "content": c})
                continue
            parts = []
            for b in c or []:
                if b.get("type") == "text" and b.get("text"):
                    parts.append({"type": "output_text" if role == "assistant" else "input_text", "text": b["text"]})
                elif b.get("type") == "image" and role != "assistant":
                    p = self._part(b)
                    parts.append({"type": "input_image", "image_url": p["image_url"]["url"]})
            if parts:
                out.append({"role": role, "content": parts})
        return out

    def _web_body(self, system, messages, tools, max_tokens, tool_choice):
        loc = next((t.get("user_location") for t in tools or [] if t.get("type", "").startswith("web_search") and t.get("user_location")), None)
        ctx_size = next((t.get("search_context_size") for t in tools or [] if t.get("search_context_size")), None)
        max_uses = next((t.get("max_uses") for t in tools or [] if t.get("type", "").startswith("web_search") and t.get("max_uses")), None)
        web = {"type": "web_search", **({"user_location": loc} if loc else {}), **({"search_context_size": ctx_size} if ctx_size else {})}
        body = {"model": self.model, "input": self._input(messages), "tools": [web],
                "max_output_tokens": max(max_tokens, 2048), "stream": True}     # 추론 토큰 포함 한도
        if max_uses:
            body["max_tool_calls"] = int(max_uses)      # 웹 검색 호출 수 상한(검색 1회당 요금이 붙음, v4.54). 함수 도구 호출도 함께 센다
        if system:
            body["instructions"] = system
        fn = [t for t in tools or [] if not t.get("type", "").startswith("web_search")]
        if fn:
            body["tools"] += [{"type": "function", "name": t["name"], "description": t.get("description", ""),
                               "parameters": t.get("input_schema") or {"type": "object", "properties": {}}} for t in fn]
        if tool_choice and tool_choice.get("type") == "any":
            body["tool_choice"] = "required"
        return body

    def _stream_web(self, system, messages, tools, max_tokens, tool_choice):
        body = self._web_body(system, messages, tools, max_tokens, tool_choice)
        try:
            with self._http.stream("POST", self._resp_url, json=body, headers=self._headers(), timeout=httpx.Timeout(120.0, connect=10.0)) as r:
                if r.status_code != 200:
                    raise AIError(f"{self.label} 웹 검색 호출 실패({r.status_code}) {_err(r.read())}".strip(), r.status_code)
                tok_in = tok_out = 0
                stop, searched_since_text, emitted, seen = None, False, False, set()
                for line in r.iter_lines():
                    if not line.startswith("data:"):
                        continue
                    try:
                        d = json.loads(line[5:].strip())
                    except ValueError:
                        continue
                    t = d.get("type", "")
                    if t == "response.output_text.delta":
                        if searched_since_text and emitted:
                            yield {"type": "text", "text": "\n\n"}          # 검색 직후 이어지는 글은 문단 구분
                        searched_since_text = False
                        if d.get("delta"):
                            emitted = True
                            yield {"type": "text", "text": d["delta"]}
                    elif t == "response.output_text.annotation.added":
                        a = d.get("annotation") or {}
                        if a.get("type") == "url_citation" and a.get("url") and a["url"] not in seen:
                            seen.add(a["url"])
                            yield {"type": "sources", "items": [{"title": a.get("title", ""), "url": a["url"]}]}
                    elif t == "response.output_item.done":
                        it = d.get("item") or {}
                        if it.get("type") == "web_search_call":
                            act = it.get("action") or {}
                            if it.get("status") == "failed":
                                yield {"type": "search_error", "code": "search_failed"}
                            elif act.get("type", "search") == "search":
                                searched_since_text = True
                                yield {"type": "search", "query": str(act.get("query", ""))[:200]}
                        elif it.get("type") == "function_call":
                            yield {"type": "tool", "name": it.get("name"), "input": self._args(it.get("arguments"))}
                    elif t in ("response.completed", "response.incomplete"):
                        resp = d.get("response") or {}
                        u = resp.get("usage") or {}
                        tok_in, tok_out = int(u.get("input_tokens", 0) or 0), int(u.get("output_tokens", 0) or 0)
                        reason = (resp.get("incomplete_details") or {}).get("reason")
                        stop = "max_tokens" if reason == "max_output_tokens" else ("refusal" if reason == "content_filter" else "end_turn")
                    elif t in ("response.failed", "error"):
                        e = (d.get("response") or {}).get("error") or d.get("error") or d
                        raise AIError(f"{self.label} 응답 중 오류: " + str(e.get("message", "") if isinstance(e, dict) else e)[:160])
                if stop:
                    yield {"type": "stop", "reason": stop}
                yield {"type": "usage", "in": tok_in, "out": tok_out}
        except httpx.HTTPError as e:
            raise AIError(f"{self.label} 서버와의 연결이 끊어졌습니다.") from e
