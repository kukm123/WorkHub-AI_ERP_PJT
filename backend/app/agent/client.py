"""Anthropic Messages API 호출 래퍼(httpx 직접 호출, SDK 의존 없음). 서버에서만 사용하며 키는 서버(환경변수 또는 암호화 저장)에서만 읽는다.
- 모델은 소유자가 [설정 > AI·MCP 연결 > AI 연결]에서 고른다(기본 claude-haiku-5-5). 다른 회사 모델은 agent/openai_compat.py.
- complete(): 한 번에 받는 호출 / stream(): 스트리밍(SSE)을 정규화된 이벤트로 돌려주는 호출(텍스트·웹 검색·출처·도구 호출).
- 호출 횟수 제한·사용량 집계는 agent/usage.py, 호출 전 입력 길이 제한은 services/bot_service.py 가 담당.
구현 시점: Phase 6
"""
import json

import httpx

ALLOWED_MODEL = DEFAULT_MODEL = "claude-haiku-5-5"     # 기본 모델(예전 이름 ALLOWED_MODEL 은 호환용)
BASE_URL = "https://api.anthropic.com/v1"
URL = BASE_URL + "/messages"
VERSION = "2023-06-01"


class AIError(Exception):
    """Claude 호출 실패(네트워크·인증·한도·서버 오류). 사용자에게는 일반 챗봇으로 전환해 안내한다."""

    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status


def _error_message(raw) -> str:
    try:
        return (json.loads(raw).get("error", {}) or {}).get("message", "")
    except (ValueError, AttributeError):
        return ""


class ClaudeClient:
    kind = "anthropic"

    def __init__(self, api_key: str, model: str = DEFAULT_MODEL, timeout: float = 30.0, transport=None, base_url: str = BASE_URL):
        if not (model or "").strip():
            raise ValueError("모델 이름이 필요합니다.")
        self._key = api_key
        self.model = model.strip()
        self._url = (base_url or BASE_URL).rstrip("/") + "/messages"
        self._http = httpx.Client(timeout=timeout, transport=transport)

    def __repr__(self):            # 키를 repr·로그에 남기지 않는다
        return f"<ClaudeClient {self.model}>"

    def _headers(self):
        return {"x-api-key": self._key, "anthropic-version": VERSION, "content-type": "application/json"}

    def _body(self, system, messages, tools, max_tokens, stream=False, tool_choice=None):
        # 생각(thinking)을 끈다: 켜 두면 생각이 max_tokens 를 모두 써서 답변 텍스트가 비는 경우가 있었고, 근태 봇에는 불필요하다.
        body = {"model": self.model, "max_tokens": max_tokens, "system": system, "messages": messages, "thinking": {"type": "disabled"}}
        if tools:
            body["tools"] = [{k: v for k, v in t.items() if k != "search_context_size"} for t in tools]   # OpenAI 전용 키는 빼고 보낸다
        if tool_choice:
            body["tool_choice"] = tool_choice
        if stream:
            body["stream"] = True
        return body

    def complete(self, system: str, messages: list, tools: list | None = None, max_tokens: int = 600, tool_choice=None, timeout: float | None = None) -> dict:
        """반환: {"text": 이어 붙인 텍스트, "tool": {"name","input"} | None, "usage": {...}}. timeout: 이 호출만 다른 제한 시간(예: PDF OCR)"""
        try:
            kw = {"timeout": timeout} if timeout else {}
            r = self._http.post(self._url, json=self._body(system, messages, tools, max_tokens, tool_choice=tool_choice), headers=self._headers(), **kw)
        except httpx.HTTPError as e:   # 키가 메시지에 섞일 일은 없지만 예외 원문은 노출하지 않는다
            raise AIError("Claude 서버에 연결하지 못했습니다.") from e
        if r.status_code != 200:
            raise AIError(f"Claude 호출 실패({r.status_code}) {_error_message(r.content)[:120]}".strip(), r.status_code)
        try:
            data = r.json()
            text, tool, blocks, uses = [], None, [], []
            for b in data.get("content", []):
                if b.get("type") == "text":
                    if b.get("text"):
                        text.append(b.get("text", ""))
                        blocks.append({"type": "text", "text": b.get("text", "")})
                elif b.get("type") == "tool_use":
                    use = {"id": b.get("id"), "name": b.get("name"), "input": b.get("input") or {}}
                    uses.append(use)
                    blocks.append({"type": "tool_use", **use})
                    if tool is None:
                        tool = {"name": use["name"], "input": use["input"]}
            return {"text": "\n".join(text).strip(), "tool": tool, "tool_uses": uses, "blocks": blocks,
                    "usage": data.get("usage", {}), "stop": data.get("stop_reason")}
        except (ValueError, AttributeError) as e:
            raise AIError("Claude 응답을 해석하지 못했습니다.") from e

    def stream(self, system: str, messages: list, tools: list | None = None, max_tokens: int = 600, tool_choice=None):
        """스트리밍 호출. 정규화된 이벤트를 차례로 돌려준다.
        {"type":"text","text"} · {"type":"search","query"} · {"type":"sources","items":[{title,url}]} ·
        {"type":"search_error","code"} · {"type":"tool","name","input"} · {"type":"stop","reason"} · {"type":"usage","in","out"}(마지막, 토큰 집계용)
        요청 자체가 실패하면(인증·한도 등) 첫 이벤트 전에 AIError 가 발생한다."""
        try:
            with self._http.stream("POST", self._url, json=self._body(system, messages, tools, max_tokens, True, tool_choice), headers=self._headers(),
                                   timeout=httpx.Timeout(90.0, connect=10.0)) as r:
                if r.status_code != 200:
                    raise AIError(f"Claude 호출 실패({r.status_code}) {_error_message(r.read())[:160]}".strip(), r.status_code)
                blocks, emitted, prev = {}, False, None
                tok_in = tok_out = 0
                for line in r.iter_lines():
                    if not line.startswith("data:"):
                        continue
                    try:
                        d = json.loads(line[5:].strip())
                    except ValueError:
                        continue
                    t = d.get("type")
                    if t == "message_start":
                        u = (d.get("message") or {}).get("usage") or {}
                        tok_in += int(u.get("input_tokens", 0) or 0) + int(u.get("cache_creation_input_tokens", 0) or 0) + int(u.get("cache_read_input_tokens", 0) or 0)
                        tok_out += int(u.get("output_tokens", 0) or 0)
                    elif t == "content_block_start":
                        cb = d.get("content_block", {})
                        blocks[d["index"]] = {"type": cb.get("type"), "name": cb.get("name"), "id": cb.get("id"), "json": []}
                        if cb.get("type") == "text" and emitted and prev in ("server_tool_use", "web_search_tool_result"):
                            yield {"type": "text", "text": "\n\n"}          # 검색 직후에 이어지는 텍스트는 문단 구분(인용 때문에 쪼개진 블록은 그대로 이어 붙임)
                        prev = cb.get("type")
                        if cb.get("type") == "web_search_tool_result":
                            c = cb.get("content")
                            if isinstance(c, list):
                                yield {"type": "sources", "items": [{"title": x.get("title", ""), "url": x.get("url", "")} for x in c if x.get("url")]}
                            elif isinstance(c, dict):
                                yield {"type": "search_error", "code": c.get("error_code", "error")}
                    elif t == "content_block_delta":
                        dl, b = d.get("delta", {}), blocks.get(d.get("index"))
                        if dl.get("type") == "text_delta":
                            emitted = True
                            yield {"type": "text", "text": dl.get("text", "")}
                        elif dl.get("type") == "input_json_delta" and b is not None:
                            b["json"].append(dl.get("partial_json", ""))
                    elif t == "content_block_stop":
                        b = blocks.pop(d.get("index"), None)
                        if b and b["type"] in ("tool_use", "server_tool_use"):
                            try:
                                inp = json.loads("".join(b["json"]) or "{}")
                            except ValueError:
                                inp = {}
                            if b["type"] == "tool_use":
                                yield {"type": "tool", "id": b.get("id"), "name": b["name"], "input": inp}
                            elif b["name"] == "web_search":
                                yield {"type": "search", "query": str(inp.get("query", ""))[:200]}
                    elif t == "message_delta":
                        u = d.get("usage") or {}
                        if u.get("output_tokens") is not None:
                            tok_out = max(tok_out, int(u["output_tokens"]))      # message_delta 의 output_tokens 는 누적값
                        if u.get("input_tokens"):
                            tok_in = max(tok_in, int(u["input_tokens"]))
                        yield {"type": "stop", "reason": (d.get("delta") or {}).get("stop_reason")}
                    elif t == "error":
                        raise AIError("Claude 응답 중 오류: " + str((d.get("error") or {}).get("message", ""))[:120])
                yield {"type": "usage", "in": tok_in, "out": tok_out}
        except httpx.HTTPError as e:
            raise AIError("Claude 서버와의 연결이 끊어졌습니다.") from e


AnthropicClient = ClaudeClient
