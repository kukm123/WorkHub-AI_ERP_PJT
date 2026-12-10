"""my AI 경로 판단(LLM 분류기) 실측. pytest 대상이 아니며, 실제 API 를 호출하므로 비용이 듭니다(케이스당 짧은 호출 1회).

사용(backend/ 에서):
  python tests/ai_eval/route_check.py            # dev 분할만(튜닝용)
  python tests/ai_eval/route_check.py --holdout  # holdout 분할만(출시 판정용, 튜닝 중에는 돌리지 않음)
  python tests/ai_eval/route_check.py --limit 50 # 앞에서 50건만

판정: 골든 케이스는 모두 회사·본인 업무 질문이므로 GENERAL(웹 검색)·OTHER 로 가면 실패입니다.
아래 OUTSIDE 문장은 바깥 정보 질문이므로 GENERAL 이어야 합니다.
키: workhub/.env 의 GPT_API_KEY 가 있으면 OpenAI GPT(운영 자동 배정 1순위와 같은 gpt-6-luna), 없으면 ANTHROPIC_API_KEY.
GPT_API_KEY 는 이 스크립트만 읽는 로컬 테스트용입니다(서버 설정·배포에 쓰이지 않음, .env 는 .gcloudignore·.dockerignore 로 제외). 출력에 키를 찍지 않습니다.
"""
import glob
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from app.agent import prompts  # noqa: E402
from app.agent.client import AIError, ClaudeClient  # noqa: E402
from app.agent.hub import PRESETS  # noqa: E402
from app.agent.openai_compat import OpenAICompatClient  # noqa: E402
from app.config import ROOT, _load_dotenv, load_settings  # noqa: E402
from app.services.bot_service import _rule_route  # noqa: E402

OUTSIDE = ["엔비디아 주가 어때?", "부산 내일 비 와?", "근로기준법상 주 52시간 예외 업종은?", "파이썬 리스트 중복 제거하는 법",
           "TypeError: undefined is not a function", "영어로 번역해줘: 회의는 3시입니다", "올해 최저임금 얼마야?"]


USED = {"in": 0, "out": 0, "calls": 0}


def make_client():
    gpt = (_load_dotenv(ROOT / ".env").get("GPT_API_KEY") or "").strip()
    if gpt:
        p = PRESETS["openai"]
        return OpenAICompatClient(gpt, "gpt-6-luna", p["base_url"], token_param=p.get("token_param", "max_tokens"),
                                  stream_usage=p.get("stream_usage", True), label="GPT(로컬 테스트 키)")
    s = load_settings()
    if not s.anthropic_api_key:
        sys.exit("GPT_API_KEY 또는 ANTHROPIC_API_KEY 가 없습니다(workhub/.env).")
    return ClaudeClient(s.anthropic_api_key, s.anthropic_model)


def classify(ai, text):
    rule = _rule_route(text)
    if rule:
        return rule.upper()
    r = ai.complete(prompts.CLASSIFY, [{"role": "user", "content": text}], None, 8)
    u = r.get("usage") or {}
    USED["in"] += int(u.get("input_tokens", 0) or 0)
    USED["out"] += int(u.get("output_tokens", 0) or 0)
    USED["calls"] += 1
    head = (r.get("text") or "").strip().upper()[:1]
    return {"I": "INTERNAL", "G": "GENERAL", "O": "OTHER"}.get(head, "SYSTEM")


def main():
    split = "holdout" if "--holdout" in sys.argv else "dev"
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
    ai = make_client()
    print(f"연결: {getattr(ai, 'label', 'Claude')} · 모델 {ai.model}")
    cases = []
    for p in sorted(glob.glob(str(Path(__file__).parent / "cases" / "*.jsonl"))):
        for line in open(p, encoding="utf-8"):
            c = json.loads(line)
            if c["split"] == split and not c["input"]["history"]:
                cases.append((c["id"], c["input"]["text"], "WORK"))
    cases = cases[:limit] if limit else cases
    cases += [(f"OUT-{i + 1}", t, "GENERAL") for i, t in enumerate(OUTSIDE)]
    bad, by = [], {}
    for cid, text, want in cases:
        try:
            got = classify(ai, text)
        except AIError as e:
            sys.exit(f"호출 실패: {e}")
        ok = got == "GENERAL" if want == "GENERAL" else got in ("SYSTEM", "INTERNAL")
        dom = cid.split("-")[0]
        n, k = by.get(dom, (0, 0))
        by[dom] = (n + 1, k + ok)
        if not ok:
            bad.append(f"{cid} [{want}] {text} → {got}")
    total, good = len(cases), sum(k for _, k in by.values())
    print(f"분할={split} 정확 {good}/{total} · 호출 {USED['calls']}회 · 토큰 입력 {USED['in']:,} / 출력 {USED['out']:,}")
    for dom, (n, k) in sorted(by.items()):
        print(f"  {dom}: {k}/{n}")
    for b in bad:
        print("  실패", b)


if __name__ == "__main__":
    main()
