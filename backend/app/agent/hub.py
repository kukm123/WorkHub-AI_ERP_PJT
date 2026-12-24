"""AI 연결 허브: 소유자가 [설정 > AI·MCP 연결 > AI 연결]에 등록한 외부·사내 LLM 연결을 작업별로 골라(1개 이상, 순서대로 대체) 호출한다.
- 연결(ai_connections): 제공사 프리셋(Claude·GPT·Grok·Kimi·DeepSeek·Gemini·사내 OpenAI 호환), 모델, API 키(AUTH_SECRET 에서 만든 키로
  암호화 저장, 화면에는 끝 4자리만), 기능(도구·이미지·PDF·웹 검색), 외부/사내 구분, 사내 데이터 전송 허용 여부.
- 작업 배정(ai_settings/routing): 작업마다 연결 id 목록(앞에서부터 시도, 실패하면 다음 연결). 비어 있으면 '자동' = 쓸 수 있는 연결 순서.
- 사내 데이터를 보내는 작업(데이터 분석·OCR·요약·1:1 대화 요약)은 사내 연결이거나 '사내 데이터 전송 허용'을 켠 외부 연결에만 보낸다.
- 환경변수 ANTHROPIC_API_KEY 가 있으면 읽기 전용 연결 'env' 로 함께 보인다(예전 설정 호환).
- 테스트는 ctx.ai 에 가짜 클라이언트를 끼우면 모든 작업이 그 클라이언트를 쓴다.
구현 시점: v4.32 (AI 연결 설정)
"""
import base64
import hashlib
import threading

from app.agent.client import AIError, BASE_URL as ANTHROPIC_URL, DEFAULT_MODEL, ClaudeClient
from app.agent.openai_compat import OpenAICompatClient

CONN = "ai_connections"
CONF = "ai_settings"
CONF_ID = "routing"
USAGE = "ai_conn_usage"

PRESETS = {
    "anthropic": {"name": "Anthropic Claude", "kind": "anthropic", "base_url": ANTHROPIC_URL,
                  "models": ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
                  "caps": {"tools": True, "vision": True, "pdf": True, "web": True}, "external": True},
    "openai": {"name": "OpenAI GPT", "kind": "openai", "base_url": "https://api.openai.com/v1", "models": ["gpt-6-luna"],
               "caps": {"tools": True, "vision": True, "pdf": True, "web": True}, "external": True, "token_param": "max_completion_tokens",
               "web_api": "responses"},
    "xai": {"name": "xAI Grok", "kind": "openai", "base_url": "https://api.x.ai/v1", "models": ["grok-4-fast", "grok-4"],
            "caps": {"tools": True, "vision": True, "pdf": False, "web": False}, "external": True},
    "moonshot": {"name": "Moonshot Kimi", "kind": "openai", "base_url": "https://api.moonshot.ai/v1", "models": ["kimi-k2-turbo-preview", "kimi-k2-0905-preview"],
                 "caps": {"tools": True, "vision": False, "pdf": False, "web": False}, "external": True, "stream_usage": False},
    "deepseek": {"name": "DeepSeek", "kind": "openai", "base_url": "https://api.deepseek.com/v1", "models": ["deepseek-chat"],
                 "caps": {"tools": True, "vision": False, "pdf": False, "web": False}, "external": True},
    "gemini": {"name": "Google Gemini", "kind": "openai", "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
               "models": ["gemini-2.5-flash", "gemini-2.5-pro"], "caps": {"tools": True, "vision": True, "pdf": False, "web": False}, "external": True},
    "custom": {"name": "사내·기타(OpenAI 호환)", "kind": "openai", "base_url": "http://localhost:11434/v1", "models": [],
               "caps": {"tools": True, "vision": False, "pdf": False, "web": False}, "external": False, "key_optional": True, "stream_usage": False},
}

# OpenAI 는 비용 관리를 위해 GPT-6 Luna 만 쓴다(v4.54). Terra·Sol 등 상위 모델은 저장도, 호출도 하지 않는다.
OPENAI_ALLOWED = ("gpt-6-luna",)


def model_blocked(preset: str, model: str) -> bool:
    return preset == "openai" and not str(model or "").lower().startswith(OPENAI_ALLOWED)


# 작업: needs = 꼭 있어야 하는 기능, company = 사내 데이터를 보내는 작업(외부 연결은 '사내 데이터 전송 허용'이 켜져 있어야 함)
TASKS = [
    {"id": "chat", "name": "명령 해석·대화", "needs": ["tools"], "company": False,
     "desc": "질문 분류, 근태·휴가 명령 제안([실행]은 사용자가), 가벼운 대화", "sends": "질문 문장·최근 대화·본인 오늘 근태 상태와 잔여 연차"},
    {"id": "web", "name": "외부 검색 질문", "needs": [], "prefer": "web", "company": False,
     "desc": "웹 검색 → 원인 분석 → 대응 방안. 웹 검색이 없는 연결은 일반 지식으로 답합니다", "sends": "질문 문장·최근 대화"},
    {"id": "analysis", "name": "사내 데이터 분석", "needs": ["tools"], "company": True,
     "desc": "근태 통계 질문을 도구로 집계(5명 미만 집계 차단)", "sends": "질문 문장·집계값(평균·표준편차 등)·조직명·기간"},
    {"id": "summary", "name": "300자 요약", "needs": [], "company": True,
     "desc": "문서·지정한 글의 300자 요약", "sends": "문서 텍스트(앞부분)·지정한 글"},
    {"id": "dm", "name": "1:1 대화 요약", "needs": ["tools"], "company": True,
     "desc": "화자별 300자 요약과 정리 요약 카드", "sends": "대화 원문(화자 이름 포함)·대화에 올린 내역"},
]
TASK_IDS = [t["id"] for t in TASKS]
TASK = {t["id"]: t for t in TASKS}
CAP_NAMES = {"tools": "도구 호출", "vision": "이미지 입력", "pdf": "PDF 입력", "web": "웹 검색"}


# ---------- API 키 암호화(Fernet, AUTH_SECRET 에서 키를 만든다. AUTH_SECRET 을 바꾸면 키를 다시 입력해야 함) ----------
def _fernet(secret: str):
    from cryptography.fernet import Fernet
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"workhub/ai-key/v1|" + secret.encode()).digest()))


def encrypt_key(secret: str, key: str) -> str:
    return _fernet(secret).encrypt(key.encode()).decode() if key else ""


def decrypt_key(secret: str, enc: str) -> str | None:
    """복호화 실패(AUTH_SECRET 변경 등)면 None."""
    if not enc:
        return ""
    try:
        return _fernet(secret).decrypt(enc.encode()).decode()
    except Exception:
        return None


# ---------- 연결 목록 ----------
def env_connection(settings) -> dict | None:
    if not settings.anthropic_api_key:
        return None
    return {"id": "env", "name": "Claude (서버 환경변수 키)", "preset": "anthropic", "base_url": ANTHROPIC_URL,
            "model": settings.anthropic_model or DEFAULT_MODEL, "caps": dict(PRESETS["anthropic"]["caps"]), "external": True,
            "company_data": True, "on": True, "env": True, "key_tail": settings.anthropic_api_key[-4:], "ver": 0}


def connections(ctx) -> list:
    """환경변수 연결(있으면) + 저장된 연결(만든 순서)."""
    env = env_connection(ctx.settings)
    saved = sorted(ctx.repo.find(CONN), key=lambda c: (c.get("created", ""), c["id"]))
    # v4.38 이전 OpenAI 연결은 웹 검색이 잠겨(꺼짐) 저장됨 → 소유자가 직접 정하기 전까지는 켠 것으로 본다(저장값은 그대로)
    saved = [{**c, "caps": {**(c.get("caps") or {}), "web": True}} if PRESETS.get(c.get("preset"), {}).get("web_api") and not c.get("web_set") else c
             for c in saved]
    return ([env] if env else []) + saved


def routing(ctx) -> dict:
    d = ctx.repo.get(CONF, CONF_ID) or {}
    return {t: list((d.get("tasks") or {}).get(t) or []) for t in TASK_IDS}


def key_of(ctx, conn) -> str | None:
    if conn.get("env"):
        return ctx.settings.anthropic_api_key
    return decrypt_key(ctx.settings.auth_secret, conn.get("key_enc", ""))


def problem(ctx, conn, task: str) -> str | None:
    """이 연결을 이 작업에 쓸 수 없는 이유(쓸 수 있으면 None)."""
    t = TASK[task]
    if not conn.get("on", True):
        return "꺼져 있음"
    if model_blocked(conn.get("preset"), conn.get("model")):
        return "허용되지 않은 모델(OpenAI 는 GPT-6 Luna 만)"
    key = key_of(ctx, conn)
    if key is None:
        return "API 키를 다시 입력해야 함"
    if not key and not PRESETS.get(conn.get("preset"), {}).get("key_optional"):
        return "API 키 없음"
    caps = conn.get("caps") or {}
    miss = [CAP_NAMES[c] for c in t["needs"] if not caps.get(c)]
    if miss:
        return f"{'·'.join(miss)} 미지원"
    if t["company"] and conn.get("external", True) and not conn.get("company_data"):
        return "사내 데이터 전송 허용 안 됨"
    return None


def auto_rank(conn) -> int:
    """'자동' 배정의 기본 우선순위(소유자 결정): 1순위 Claude Haiku(환경변수 연결 포함), 2순위 OpenAI GPT-6 Luna, 나머지는 표 순서(만든 순서)."""
    model = str(conn.get("model") or "").lower()
    kind = (PRESETS.get(conn.get("preset")) or {}).get("kind")
    if kind == "openai" and conn.get("preset") == "openai" and model.startswith("gpt-6-luna"):
        return 1
    if kind == "anthropic" and "haiku" in model:
        return 0
    return 2


def chain(ctx, task: str) -> list:
    """작업에 실제로 쓸 연결(순서대로). 배정이 비어 있으면 쓸 수 있는 연결 전부(자동: Claude Haiku → GPT-6 Luna → 나머지 표 순서)."""
    conns = connections(ctx)
    ids = routing(ctx)[task]
    by = {c["id"]: c for c in conns}
    picked = [by[i] for i in ids if i in by] if ids else sorted(conns, key=auto_rank)     # 정렬은 안정적: 같은 순위는 표 순서
    return [c for c in picked if problem(ctx, c, task) is None]


def label(conn) -> str:
    p = PRESETS.get(conn.get("preset"), {})
    return f"{conn.get('name') or p.get('name', 'AI')} · {conn.get('model', '')}".strip(" ·")


# ---------- 클라이언트 ----------
_cache: dict = {}
_lock = threading.Lock()


def build(ctx, conn, key=None, transport=None):
    """연결 → 클라이언트(ClaudeClient | OpenAICompatClient). 같은 연결·버전이면 재사용(HTTP 연결 재사용)."""
    key = key_of(ctx, conn) if key is None else key
    p = PRESETS.get(conn.get("preset")) or PRESETS["custom"]
    ck = (conn["id"], conn.get("ver", 0), conn.get("model"), conn.get("base_url"), hashlib.sha256((key or "").encode()).hexdigest())
    if transport is None:
        with _lock:
            if ck in _cache:
                return _cache[ck]
    if p["kind"] == "anthropic":
        c = ClaudeClient(key, conn.get("model") or DEFAULT_MODEL, transport=transport, base_url=conn.get("base_url") or ANTHROPIC_URL)
    else:
        c = OpenAICompatClient(key, conn.get("model", ""), conn.get("base_url") or p["base_url"], transport=transport, caps=conn.get("caps"),
                               label=conn.get("name") or p["name"], token_param=p.get("token_param", "max_tokens"),
                               stream_usage=p.get("stream_usage", True), web_api=p.get("web_api"))
    if transport is None:
        with _lock:
            for k in [k for k in _cache if k[0] == conn["id"]]:
                _cache.pop(k, None)
            _cache[ck] = c
    return c


def _count(ctx, conn, inp: int, out: int, err: bool = False):
    """연결별 오늘(KST) 호출·토큰·오류 수. 집계 실패가 응답을 막지 않게 오류는 삼킨다."""
    try:
        day = ctx.clock.today()
        key = f"{conn['id']}_{day}"
        with ctx.repo.atomic():
            d = ctx.repo.get(USAGE, key) or {"conn": conn["id"], "day": day, "n": 0, "in": 0, "out": 0, "err": 0}
            if err:
                d["err"] = int(d.get("err", 0)) + 1
            else:
                d["n"] += 1
                d["in"] += int(inp or 0)
                d["out"] += int(out or 0)
            ctx.repo.put(USAGE, key, d)
    except Exception:
        pass


class Routed:
    """작업 하나에 배정된 연결들을 순서대로 시도하는 클라이언트(ClaudeClient 와 같은 complete()/stream())."""

    def __init__(self, ctx, task, conns):
        self.ctx, self.task, self.conns = ctx, task, conns
        self.used = None             # 마지막으로 답한 연결(안내 문구에 이름 표시)

    @property
    def model(self):
        return (self.used or self.conns[0]).get("model")

    def _clients(self):
        for conn in self.conns:
            try:
                yield conn, build(self.ctx, conn)
            except (ValueError, ImportError):
                continue

    def complete(self, *a, **kw):
        last = AIError("사용할 수 있는 AI 연결이 없습니다.", 503)
        for conn, c in self._clients():
            try:
                r = c.complete(*a, **kw)
            except AIError as e:
                last = e
                _count(self.ctx, conn, 0, 0, err=True)
                continue
            u = r.get("usage") or {}
            _count(self.ctx, conn, u.get("input_tokens", 0), u.get("output_tokens", 0))
            self.used = conn
            return r
        raise last

    def stream(self, *a, **kw):
        last = AIError("사용할 수 있는 AI 연결이 없습니다.", 503)
        for conn, c in self._clients():
            started = False
            try:
                for ev in c.stream(*a, **kw):
                    if not started:
                        started, self.used = True, conn
                    if ev["type"] == "usage":
                        _count(self.ctx, conn, ev.get("in", 0), ev.get("out", 0))
                    yield ev
                return
            except AIError as e:
                _count(self.ctx, conn, 0, 0, err=True)
                if started:          # 이미 답이 나가기 시작했으면 다른 연결로 바꾸지 않는다
                    raise
                last = e
        raise last


def client(ctx, task: str):
    """작업에 쓸 클라이언트. 없으면 None(일반 챗봇·처리 안 함). 테스트가 ctx.ai 를 끼웠으면 그것을 쓴다."""
    if ctx.ai is not None:
        return ctx.ai
    conns = chain(ctx, task)
    return Routed(ctx, task, conns) if conns else None


def used_conn(ai) -> dict | None:
    return getattr(ai, "used", None) if isinstance(ai, Routed) else None


def notice_target(ai) -> str:
    """외부 처리 안내에 쓰는 '어디로 보냈는지' 문구."""
    c = used_conn(ai)
    if not c:
        return "외부 AI 서비스"
    kind = "사내 AI 서버" if not c.get("external", True) else "외부 AI 서비스"
    return f"{kind}({label(c)})"


def is_external(ai) -> bool:
    c = used_conn(ai)
    return True if c is None else bool(c.get("external", True))


def summary(ctx) -> dict:
    """화면 표시용: 작업별로 지금 쓰이는 첫 연결 이름(없으면 None)."""
    if ctx.ai is not None:
        m = getattr(ctx.ai, "model", DEFAULT_MODEL)
        return {t: m for t in TASK_IDS}
    out = {}
    for t in TASK_IDS:
        cs = chain(ctx, t)
        out[t] = label(cs[0]) if cs else None
    return out
