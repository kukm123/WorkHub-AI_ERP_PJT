"""my AI 봇: 자연어 → AI(설정 > AI·MCP 연결 > AI 연결에서 작업별로 배정한 연결, 기본 Claude 하이쿠 5.5)가 질문을 판단해 처리한다.
작업 배정: 분류·시스템 답·기타 = chat, 일반 질문(웹 검색) = web, 내부 데이터 분석 = analysis (agent/hub.py).
1단계 판단(한 번의 호출): 시스템 질문(근태·휴가)이면 답하거나 명령을 '제안'(실행은 사용자가 [실행]을 눌러 기존 API 로),
                        시스템과 무관한 일반 질문이면 route_general 도구로 넘긴다.
2단계(일반 질문): 웹 검색 → 원인 분석 → 대응 방안을 스트리밍으로 답한다(회사 데이터 접근 도구 없음, 출처 표시).
- 사람당 하루(KST) 입력 200만·출력 100만 토큰(모든 연결 합산). 둘 중 하나라도 이미 채워져 있으면 그 사용자는 호출 없이 일반 챗봇으로 전환한다.
- 키가 없거나 호출이 실패해도 일반 챗봇으로 응답한다. 슬래시 명령(/출근 등)은 AI 를 거치지 않으며 토큰에 포함되지 않는다.
구현 시점: Phase 6
"""
import json
import re

from app.agent import fallback, followup, guard, hub, prompts, usage
from app.agent.client import AIError
from app.agent.tools import ANALYZE_TOOL, NO_ARGS, READ_TOOLS, SYSTEM_TOOLS, TOOLS, WEB_TOOL, WEB_TOOL_DEEP
from app.services import auto_punch_service, my_dash
from app.domain.dates import add_days, dow_of, is_date, is_workday, monday_of
from app.domain.regime import site_of
from app.services.settings_service import load_cfg
from app.errors import bad_request
from app.services import analysis_service
from app.services import attendance_service as att
from app.services import leave_ot_service as lv
from app.services import chat_actions
from app.services import chat_guard as CG
from app.services import chat_lookup, entry_service, list_pick, my_info

GENERAL_MAX_TOKENS = 2500


def usage_view(ctx, user) -> dict:
    tasks = hub.summary(ctx)
    return {**usage.get(ctx, user["id"]), "enabled": tasks["chat"] is not None, "model": tasks["chat"] or "", "tasks": tasks}


def _rec_text(p: dict) -> str:
    """근태 기록 한 건을 모델이 읽을 문장으로: '09:02 출근(본사)'. 장소 이름만 쓰고 좌표는 넣지 않는다.
    '최근 내 위치 등록' 같은 조회에 장소·시각으로 답할 수 있게 한다(v4.61)."""
    place = p.get("client") or p.get("site") or ""
    if p.get("time_only"):
        place = "위치 없이 시간만"
    tail = (f"({place})" if place else "") + ("[자동]" if p.get("auto") else "")
    if p.get("status") and p["status"] != "정상":
        tail += f"[{p['status']}]"
    return f"{p['t'][11:16]} {p['kind_name']}{tail}"


def _last_record(ctx, user):
    """가장 최근 근태 기록(취소·반려 제외, 날짜 무관). 없으면 None."""
    try:
        rows = [att._pub(p) for p in att.user_punches(ctx, user["id"])]
    except Exception:
        return None
    live = [p for p in rows if p["status"] not in ("취소", "반려")]
    return live[-1] if live else None


def _system(ctx, user, today: str) -> str:
    d = att.day_view(ctx, user, today)
    b = lv.balance(ctx, user, today)
    rg = d["regime"]
    regime = rg["name"] + ("" if rg["type"] == "free" else f"({rg['start']}~{rg['end']})")
    live = [p for p in d["punches"] if p["status"] not in ("취소", "반려")]
    recs = ", ".join(_rec_text(p) for p in live)
    if d["open"]:
        state = f"근무 중({d['open']['t'][11:16]} {d['open']['kind_name']})"
    elif live:
        state = "퇴근함"
    else:
        state = "오늘 기록 없음"
    if recs:
        state += f" · 오늘 기록: {recs}"
    last = _last_record(ctx, user)
    if last:
        state += f" · 최근 기록: {last['t'][:10]} {_rec_text(last)}"
    try:
        from app.services import attendance_report as AR
        from app.services.my_info import hm
        ps = att.user_punches(ctx, user["id"])
        w = att.week_view(ctx, user, monday_of(today))
        row = next((r for r in w["rows"] if r["day"] == today), None)
        live = AR.today_live(ctx, user, ps)        # v4.94 근무 중이면 실제 경과(외근일 근무 구간 통째 인정 값을 쓰지 않는다)
        worked = w["worked"]
        if live is not None:
            worked += live - (row["net"] if row else 0)
            state += f" · 오늘 지금까지 근무 {hm(live)}(근무 중, 출근부터 실제 경과)"
        elif row and row.get("net"):
            state += f" · 오늘 근무 {hm(row['net'])}(휴게 차감 후)"
        state += f" · 이번 주 실근무 {hm(worked)} / 소정 {hm(w['sched'])}"
        first = AR.first_day(ps)
        state += f" · 첫 근태 기록일 {first}(그 이전은 앱 사용 전이라 기록 없음)" if first else " · 근태 기록 없음(앱 사용 전)"
    except Exception:
        pass
    try:
        auto = " / ".join(auto_punch_service.view(ctx, user)["lines"])
    except Exception:
        auto = "확인 불가"
    return prompts.build(today, dow_of(today), d["server_now"][11:16], regime, state, b["annual_left"], b["comp_balance"], _calendar(ctx, today), auto)


def _region(ctx, user) -> str:
    """웹 검색 기준 지역: 근무 사업장 주소의 시·도(좌표·상세 주소는 보내지 않음). 없으면 서울."""
    try:
        site = site_of(load_cfg(ctx.repo), user["hr"]) or {}
    except Exception:
        site = {}
    head = (site.get("addr") or "").split()
    city = re.sub(r"(특별자치시|특별자치도|특별시|광역시)$", "", head[0]) if head else ""
    return f"대한민국 {city or '서울'}"


def _enrich(ctx, user, proposal):
    """/자동출퇴근 제안: 서버가 인자를 미리 검사하고 바뀌기 전 → 후를 붙인다. 잘못된 인자면 (None, 안내문)."""
    if not proposal or proposal.get("command") != "/자동출퇴근" or not proposal.get("args"):
        return proposal, None
    try:
        pv = auto_punch_service.preview(ctx, user, proposal["args"])
    except ValueError as e:
        return None, f"자동 출퇴근 설정을 만들지 못했습니다: {e}"
    return {**proposal, "detail": {"scope": pv["scope"], "before": pv["before"], "after": pv["after"], "changed": pv["changed"]}}, None


_PREFACE = re.compile(r"(검색(해|하겠|하지 않|없이|을 통해|부터)|search|general knowledge|일반 지식으로|답(변)?(을)? ?드리겠|알려 ?드리겠|정리해 ?드리겠|살펴보겠|확인해 ?보겠|찾아보겠|I'll|I will|Let me)", re.I)


def _is_preface(p: str) -> bool:
    """답 첫 문단이 내용이 아닌 예고·서두 문장인가(짧고, 영어이거나 '검색하겠습니다' 같은 표현)."""
    p = p.strip()
    if not p or len(p) > 160 or "\n" in p:
        return False
    letters = [c for c in p if c.isalpha()]
    latin = sum(1 for c in letters if c.isascii())
    return (letters and latin / len(letters) > 0.6) or bool(_PREFACE.search(p))


def _release(buf: str, final: bool = False):
    """모아 둔 첫 문단을 내보낼지 판단: None(더 기다림) | '' (서두라 버림) | 보낼 텍스트."""
    head, sep, rest = buf.lstrip().partition("\n\n")
    if not sep and not final:
        if len(buf) >= 60 and not _is_preface(buf):      # 서두(예고 문장)가 아니면 첫 문단이 끝나기 전에도 바로 내보낸다(체감 속도, v4.52)
            return buf.lstrip()
        if len(buf) < 300:
            return None
    if sep and _is_preface(head):
        return rest.lstrip()
    if not sep and final:
        return buf
    return buf.lstrip() if sep else buf


def _calendar(ctx, today: str, n: int = 42) -> str:
    """오늘부터 n일의 날짜·요일·휴일 표(모델이 날짜를 암산하다 틀리지 않게 서버가 계산해 준다)."""
    hol = {h["d"]: h.get("n", "휴일") for h in ctx.repo.find("holidays")}
    out = []
    for i in range(n):
        d = add_days(today, i)
        tag = "오늘" if i == 0 else ""
        if d in hol:
            tag = (tag + " " if tag else "") + f"공휴일({hol[d]})"
        elif dow_of(d) in (0, 6):
            tag = (tag + " " if tag else "") + "휴일"
        out.append(f"{d[5:7]}/{d[8:10]}({prompts.DOW[dow_of(d)]}){'['+tag+']' if tag else ''}={d}")
    return " ".join(out)


SYSTEM_WORDS = re.compile(r"출근|퇴근|연차|반차|휴가|연장|지각|조퇴|외근|근태|근무|워크\s*허브|my\s*AI", re.I)
# 인사·감사·잡담: 물음표가 있어도 일반 질문(웹 검색)으로 보내지 않는다('안녕?' 에 [구글 검색] 버튼이 붙던 문제)
SMALL_TALK = re.compile(r"^\s*(안녕|안뇽|하이|헬로|hi|hello|hey|ㅎㅇ|반가워|반갑|고마워|고맙|감사|땡큐|thanks?|수고|잘\s*자|좋은\s*(아침|하루)|굿모닝|뭐\s*해|넌\s*누구|누구세요)[\s\w가-힣]{0,6}[?？!.~ㅎㅋ]*\s*$", re.I)
NOTICE_LEN = 15   # 이 길이 이하의 물음은 막지 않고 답하되, 답이 제한될 수 있다고 안내한다
SHORT_NOTE = "질문이 짧아 답변이 제한적일 수 있습니다."


# v4.61: 경로는 단어 목록이 아니라 LLM 분류기가 문장 뜻으로 정한다(사람마다 말투·줄임말이 달라 단어 목록은 빠뜨린다).
# 규칙으로 정하는 것: 슬래시 명령(/출근) → 시스템, 인사·감사만 있는 말 → 기타,
# 일정·투두 등록·조회, 다른 사람 일정·투두 → 시스템(분류기가 웹 검색으로 보내지 않게).
# SYSTEM_WORDS 는 경로를 바꾸지 않고, 일반 질문 답에 '질문이 짧아' 안내를 붙일지만 정한다.


# 사용자가 깊은 검색을 직접 요청한 말
# 최신 정보가 필요한 말(v4.55): 이 신호가 있을 때만 웹 검색 도구를 준다. 없으면 알고 있는 지식으로 답하고 [구글 검색] 버튼을 붙인다.
FRESH_WORDS = re.compile(r"오늘|어제|내일|모레|최신|최근|요즘|요새|현재|지금|실시간|방금|뉴스|기사|속보|소식|발표|공시|주가|시세|환율|금리|코스피|코스닥|나스닥|비트코인|"
                         r"날씨|기온|미세먼지|강수|태풍|가격|얼마|요금|할인|출시|신제품|업데이트|릴리스|최신\s*버전|일정|개봉|경기|스코어|순위|결과|"
                         r"선거|대표|사장|회장|CEO|인수|합병|상장|채용|20\d\d년?|올해|작년|이번\s*(주|달|해|분기)|지난\s*(주|달|해)|다음\s*(주|달)|"
                         r"조사|알아\s*봐|찾아\s*봐|검색|리서치|현황|동향|트렌드|전망|실적|매출|평판|후기|리뷰|어디서|위치|주소|영업\s*시간", re.I)   # 조사 요청·회사 정보도 검색
FOLLOW_MAX = 30          # 최신 주제의 짧은 후속 질문(예: '삼성전자는?')은 새 대상일 수 있어 1회 검색


def _web_plan(text: str, history, force: bool = False) -> str | None:
    """웹 검색 계획: 'deep'(깊게, 최대 4회) | 'one'(1회) | None(검색 없이 지식으로 답 + [구글 검색] 버튼). v4.55
    이어지는 질문은 앞선 답(대화 기록)을 쓰고, 최신 주제에서 짧게 대상만 바꿔 묻는 경우에만 1회 검색한다."""
    if force or DEEP_WORDS.search(text):
        return "deep"
    if FRESH_WORDS.search(text):
        return "one"
    if _prev_route(history) == "general" and len(text.strip()) <= FOLLOW_MAX:
        prev_q = next((h.get("text") or "" for h in reversed(history or []) if h.get("role") == "user"), "")
        if FRESH_WORDS.search(prev_q):
            return "one"
    return None


DEEP_WORDS = re.compile(r"자세히|자세하게|깊게|꼼꼼히|상세히|더\s*(찾아|검색|알아)|출처.{0,4}(더|많이)|여러\s*(출처|자료)")


# 일정·투두 등록·조회는 분류 호출 없이 시스템으로 보낸다. 그 단어가 없는 말(날씨·출퇴근만)은 그대로 둔다.
SCHEDULE_CHAT = re.compile(
    r"내일\s*일정"
    r"|일정\s*(등록|잡아|넣|추가|만들)"
    r"|(오늘|모레|이번\s*주|다음\s*주|내)\s*일정"
    r"|타인\s*일정"
    r"|다른\s*(사람|직원|동료).{0,12}일정"
    r"|남의\s*일정"
    r"|투두|할\s*일|할일"
    r"|에게.{0,30}(시켜|지시해|요청)"
)


def _rule_route(text: str) -> str | None:
    t = text.strip()
    if t.startswith("/"):
        return "system"
    if SMALL_TALK.match(t):
        return "other"
    if SCHEDULE_CHAT.search(t):
        return "system"
    return None


def _prev_route(history):
    """직전 도우미 답변이 어느 쪽(system|general)이었는지(화면이 history 항목에 route 를 실어 보냄)."""
    for h in reversed(history or []):
        if h.get("role") == "assistant":
            return h.get("route") if h.get("route") in ("system", "general", "other", "internal") else None
    return None


def _classify(ctx, ai, text, history, ctx_uid=None) -> str:
    """질문 판단: 'system'(내 업무·근태) | 'internal'(사내 집계 분석) | 'general'(외부 검색) | 'other'(기타).
    v4.61: 슬래시 명령·인사만 규칙으로 정하고, 나머지는 작은 호출 1회(응답 한 단어)로 LLM 이 뜻을 보고 정한다.
    단어 목록으로 분류 결과를 뒤집지 않는다. 실패하면 system 으로 두고 본 호출에서 오류 처리."""
    prev = _prev_route(history)
    rule = _rule_route(text)
    if rule:
        return rule
    msgs = guard.build_messages(history, text[:1500], 6, 300)
    if prev == "general":            # 일반 질문 흐름의 후속인지 판단하도록 힌트만 준다(직전이 SYSTEM 이라는 표시는 오분류를 부르므로 주지 않는다)
        msgs[-1]["content"] = f"[직전 답변 분류: {prev.upper()}]\n" + msgs[-1]["content"]
    route = "system"
    try:
        r = ai.complete(prompts.CLASSIFY, msgs, None, 8)
        u = r.get("usage") or {}
        usage.add_tokens(ctx, ctx_uid, "classify", int(u.get("input_tokens", 0) or 0), int(u.get("output_tokens", 0) or 0))
        head = (r.get("text") or "").strip().upper()[:1]
        route = "internal" if head == "I" else "general" if head == "G" else "other" if head == "O" else "system"
    except AIError as e:
        _ai_fail(ctx, ctx_uid, ai, "분류", e)
        route = "system"
    return route


def _ai_fail(ctx, uid, ai, step: str, e) -> None:
    """AI 호출 실패를 오류 기록(설정 > 모니터 > 오류)과 서버 로그에 남긴다(v4.65). 사용자가 쓴 문장은 남기지 않고
    단계·연결 이름·상태 코드·공급사 오류 문구만 남긴다. 기록 실패가 답변을 막으면 안 된다."""
    c = hub.used_conn(ai) if ai is not None else None
    who = hub.label(c) if c else type(ai).__name__
    status = int(getattr(e, "status", 0) or 0)
    msg = f"{step} · {who} · {str(e)[:120]}"
    print(f"[ai-fail] {msg} (status={status})", flush=True)
    try:
        ctx.repo.add("error_log", {"t": ctx.clock.now().isoformat(), "day": ctx.clock.today(), "uid": uid, "method": "POST",
                                   "path": "/bot/stream", "status": status or 502, "code": "ai_unavailable", "message": msg[:160],
                                   "device": "-"}, prefix="e_")
    except Exception:
        pass


def _short_question(text: str) -> bool:
    """근태 명령이 아닌 짧은 물음. 답은 그대로 하고 안내만 붙인다."""
    return len(text) <= NOTICE_LEN and ("?" in text or "？" in text) and not SYSTEM_WORDS.search(text)


LOOKUP_ROUNDS = 3       # 한 질문에서 조회 도구(lookup_my_info·lookup_stock·lookup_pjt 등)를 부를 수 있는 왕복 수(v4.76)


def _run_read(ctx, user, call, local, today, said):
    """읽기 도구 하나 실행 → (화면 이벤트 목록, 도구 결과)."""
    name, inp, evs = call.get("name"), call.get("input") or {}, []
    if name == "lookup_my_info":
        out = my_info.lookup(ctx, user, inp, local, today)
    elif name == "propose_entry":                    # v4.96 일정·투두 등록: 다 갖춰지면 양식 카드, 아니면 되묻게
        r = entry_service.propose(ctx, user, inp, today)
        if r.get("entry"):
            evs.append({"type": "entry", "entry": r["entry"]})
        elif entry_service.form_event(r):            # v5.5 빠진 항목은 말로 묻고, 받은 값을 채운 입력 양식도 함께 띄운다
            evs.append(entry_service.form_event(r))
        out = entry_service.tool_result(r)
    elif name == "lookup_stock":
        out = chat_lookup.stock(ctx, inp)
    elif name == "lookup_pjt":
        out = chat_lookup.pjt(ctx, user, inp, today)
    elif name == "lookup_pjt_thread":                # v5.7b 프로젝트 대화 스레드(읽기 전용)
        out = chat_lookup.pjt_threads(ctx, user, inp, today)
    elif name == "make_dashboard":                   # 본인 대시보드: 주제·기간만, 숫자는 화면이 /me/dashboard 로
        evs.append({"type": "dashboard", "spec": my_dash.choose(said, inp, today)})
        out = {"ok": True, "note": "대시보드를 화면에 띄웠다. 숫자를 나열하지 말고 '대시보드를 열었어요' 정도로 한 문장만 답할 것."}
    elif name == "propose_command":
        out = {"ok": True, "note": "제안으로 접수됨. 사용자가 [실행]을 눌러야 처리됩니다."}
    elif name == "propose_action":                   # v5.3 완료·삭제·취소·확정·기록 확인 카드(처리는 사용자가 [실행] 뒤 화면이)
        r = chat_actions.resolve(ctx, user, inp, today, said)
        if r.get("action"):
            evs.append({"type": "action", "action": r["action"]})
        elif (r.get("none") or r.get("error")) and not r.get("lookup"):
            evs.append({"type": "said", "text": r.get("none") or r.get("error")})      # 화면에 내지 않음: 최종 답을 맞출 때 쓴다
        out = chat_actions.tool_result(r)
    else:
        out = {"error": "알 수 없는 도구입니다."}
    return evs, out


def _fix_call(ev, said, today, prev=""):
    """모델이 넘긴 날짜를 문장의 상대 날짜(서버 계산)로 바로잡는다. (고친 이벤트, [(틀린, 맞는)])"""
    name, inp = ev.get("name"), ev.get("input") or {}
    src = said if CG.want(said, today) or CG.numeric_date(said) else (prev or said)    # 이번 말에 날짜가 없으면 직전 사용자 말
    if name == "lookup_my_info":
        inp, sw = CG.fix_lookup(inp, said, today)
    elif name == "propose_entry":
        inp, sw = CG.fix_entry(inp, src, today)
    elif name == "propose_command":
        inp, sw = CG.fix_command(inp, src, today)
    else:
        return ev, []
    return {**ev, "input": inp}, sw


def _system_rounds(ctx, user, ai, system, msgs, local, today, text="", prev=""):
    """시스템 답(v4.76): 모델이 문맥을 판단해 조회 도구를 부르면 서버가 조회해 돌려주고, 모델이 그 결과로 답한다.
    v5.0: 재고(lookup_stock)·PJT(lookup_pjt)·본인 대시보드(make_dashboard)도 같은 루프에서 처리한다.
    v5.2: 라운드의 글은 끝날 때까지 모았다가 정리해서 내보낸다(chat_guard).
      - 도구를 부른 라운드의 앞말("조회해 볼게요")은 보내지 않는다.
      - '[schedule 조회 필요: …]' 같은 계획 문구: 읽을 수 있으면 서버가 그 조회를 실행 → 아니면 tool_choice 로 한 번 다시 부름
        → 그래도 안 되면 문장에 맞는 조회를 서버가 실행해 결과로 답한다. 제안·카드가 이미 나왔으면 문구만 지운다.
      - 조회 뒤 답이 비었거나 '조회해 드릴게요'·'근태 탭을 보세요'·계획 문구면 서버가 결과로 답을 만든다.
      - 모델이 넘긴 날짜(조회 기간·일정 날짜·휴가/연장 날짜)와 답 속 날짜는 서버가 계산한 상대 날짜로 바로잡는다.
    이벤트는 ai.stream 과 같은 모양(text·tool·usage) + entry·dashboard."""
    msgs, said = list(msgs), text
    swaps, reads, carded, half, retry, forced = [], [], False, False, False, False
    prior = [m["content"] for m in msgs if m.get("role") == "assistant" and isinstance(m.get("content"), str)]   # 이전 답(섞임 제거용)
    shown = set()                                    # 이번 턴에 낸 카드: entry · proposal · action · dashboard
    told = []                                        # v5.4c 모델이 부른 확인 작업의 서버 결과: 카드 안내 또는 대상 없음 문장
    punch = False
    for rnd in range(LOOKUP_ROUNDS + 1):
        body, calls = "", []
        tools = SYSTEM_TOOLS if rnd < LOOKUP_ROUNDS else TOOLS
        for ev in ai.stream(system, msgs, tools, 700, tool_choice={"type": "any"} if retry else None):
            if ev["type"] == "text":
                body += ev["text"]
            elif ev["type"] == "tool":
                ev, sw = _fix_call(ev, said, today, prev)
                swaps += sw
                if ev.get("name") == "propose_command" and _stale_request(ev, said, prev):
                    continue                             # v5.4 이번 말이 연장·휴가가 아니면 이전 신청을 다시 제안하지 않는다(미리 보기 409 방지)
                calls.append(ev)
                if ev.get("name") == "propose_command":
                    carded = True
                    shown.add("proposal")
                    half = half or (ev.get("input") or {}).get("command") in CG.HALF_CMDS
                    punch = punch or (ev.get("input") or {}).get("command") in NO_ARGS
                    yield ev
            else:
                yield ev
        forced, retry = retry, False
        found = CG.plans(body)
        if any(c.get("name") in READ_TOOLS for c in calls):
            ids = [c.get("id") or f"call_{rnd}_{i}" for i, c in enumerate(calls)]
            clean = CG.scrub(body)                       # 앞말은 화면에 보내지 않지만 모델 이력에는 정리해서 남긴다
            msgs.append({"role": "assistant", "content": ([{"type": "text", "text": clean}] if clean else []) +
                         [{"type": "tool_use", "id": ids[i], "name": c.get("name"), "input": c.get("input") or {}} for i, c in enumerate(calls)]})
            results = []
            for i, c in enumerate(calls):
                evs, out = _run_read(ctx, user, c, local, today, said)
                for e in evs:
                    if e["type"] == "said":
                        told.append(e["text"])
                        continue
                    carded = carded or e["type"] in ("entry", "dashboard", "action")
                    shown.add(e["type"])
                    if e["type"] == "entry":                         # v5.5 마지막 양식이 빈칸 양식인가(안내 문장이 다르다)
                        (shown.add if e.get("form") else shown.discard)("form")
                    if e["type"] == "action":
                        told.append(chat_actions.guide(e["action"]["kind"], e["action"]["title"], bool(e["action"].get("blank"))))
                    yield e
                if c.get("name") == "propose_action":                # v5.4 이 종류는 서버가 이미 찾아봄(카드든 대상 없음이든 다시 만들지 않음)
                    shown.add("act:" + str((c.get("input") or {}).get("kind") or ""))
                    shown.add("acted")
                if c.get("name") in ("lookup_my_info", "lookup_stock", "lookup_pjt", "lookup_pjt_thread"):
                    reads.append((c["name"], out))
                results.append({"type": "tool_result", "tool_use_id": ids[i], "content": json.dumps(out, ensure_ascii=False)})
            msgs.append({"role": "user", "content": results})
            continue
        clean = CG.scrub(body)
        if found and not carded and not reads:          # 계획 문구만 남긴 경우(지원하지 않는 일의 '탭을 보세요' 안내는 그대로 둔다)
            call = CG.plan_call(found, said, today) if found else None
            if call and rnd < LOOKUP_ROUNDS:            # 1) 계획 문구를 읽을 수 있으면 서버가 그 조회를 실행하고 모델이 결과로 답하게
                call, sw = _fix_call(call, said, today)
                swaps += sw
                _, out = _run_read(ctx, user, call, local, today, said)
                reads.append((call["name"], out))
                cid = f"srv_{rnd}"
                msgs.append({"role": "assistant", "content": [{"type": "tool_use", "id": cid, "name": call["name"], "input": call["input"]}]})
                msgs.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": cid, "content": json.dumps(out, ensure_ascii=False)}]})
                continue
            if not forced and rnd < LOOKUP_ROUNDS:      # 2) 못 읽으면 도구를 꼭 부르게 한 번 더
                retry = True
                continue
            call = CG.guess(said, today)                 # 3) 그래도 안 되면 문장에 맞는 조회를 서버가 실행
            if call:
                call, sw = _fix_call(call, said, today)
                swaps += sw
                _, out = _run_read(ctx, user, call, local, today, said)
                reads.append((call["name"], out))
            clean = ""
        if reads and (not clean or CG.blocked(clean) or found):
            clean = CG.answer(reads, said)
        for ev in _complete(ctx, user, said, today, local, clean, reads, shown, told):   # v5.3 서버 보완(아래)
            if ev["type"] == "text":
                clean = ev["text"]
            else:
                if ev["type"] == "tool":
                    half = half or ev["input"].get("command") in CG.HALF_CMDS
                yield ev
        if punch:
            clean = CG.punch_text(clean)
        clean = CG.drop_echo(clean, prior)
        if "form" in shown:                                                # v5.5 빈칸 양식: 묻는 말 뒤에 양식 안내 한 줄
            if not re.search(r"양식", clean or ""):
                clean = (clean + "\n\n" if clean else "") + FORM_GUIDE
        elif "entry" in shown and not CG.CARD_CLAIM.search(clean or ""):     # v5.4 양식이 떴으면 안내 문장 전체를 붙인다
            clean = (clean + "\n\n" if clean else "") + ENTRY_GUIDE
        clean = CG.fix_reply(clean, said, today, swaps, half)
        if clean:
            yield {"type": "text", "text": clean}
        return


ENTRY_GUIDE = "아래 양식을 확인하고 [입력]을 누르거나 '입력'이라고 답해 주세요(항목은 [수정]이나 말로 고칠 수 있어요)."
FORM_GUIDE = "아래 양식에 바로 적고 [입력]을 눌러도 됩니다(말로 알려 주셔도 돼요)."   # v5.5 빠진 항목이 있는 등록 양식
RUN_WORD = chat_actions.RUN_WORD                   # 카드 버튼 이름(화면과 같게)


VIEW_HEAD = {"todo_view": "todo", "leave_view": "leave", "ot_view": "ot", "expense_status": "expense", "event_deleted_view": "schedule"}


def action_events(ctx, user, todo, today, said):
    """[(kind, 절)] → action 이벤트들 + 안내 글({"type":"text"}). 저장하지 않는다(AI 한도 뒤 기본 응답에서도 쓴다)."""
    notes = []
    for k, part in todo:
        r = chat_actions.resolve(ctx, user, {"kind": k}, today, part if len(part) > 4 else said)
        if r.get("thread"):                          # v5.7b 스레드 말: 할 일 화면 안내 대신 그 스레드를 먼저 보여 준다(올리기는 확인 카드로만)
            out = chat_lookup.pjt_threads(ctx, user, {"q": part if len(part) > 4 else said}, today)
            notes.append(CG.answer([("lookup_pjt_thread", out)], said) + ("\n\n" + r["none"] if k == "pjt_post" else ""))
            continue
        if r.get("action"):
            yield {"type": "action", "action": r["action"]}
            say = r["action"].get("say")                 # v5.8 계약서 확인: 짧은 요약 + 카드 안내
            notes.append((say + "\n" if say else "") + chat_actions.guide(k, r["action"]["title"], bool(r["action"].get("blank"))))
        elif r.get("none") or r.get("error"):
            txt = r.get("none") or r.get("error")
            hk = VIEW_HEAD.get(k if k in chat_actions.VIEWS else chat_actions.VIEW_OF.get(k, "")) if r.get("view") else None
            notes.append(f"{CG.HEAD[hk]}\n{txt}" if hk else txt)          # v5.7c 조회 결과는 구분 머리글
    if notes:
        yield {"type": "text", "text": "\n".join(notes)}


_OT_WORD = re.compile(r"연장|야근|초과\s*근무|OT\b", re.I)
_LV_WORD = re.compile(r"연차|반차|휴가|오전|오후|보상|쉬|휴무")


def _stale_request(ev, said, prev) -> bool:
    """모델이 낸 /연장·휴가 제안이 이번 말(또는 바로 앞 말)과 상관없는 이전 신청인가."""
    cmd = (ev.get("input") or {}).get("command") or ""
    own = CG.guess_topic(said) or chat_actions.detect(said) or len((said or "").strip()) > 20     # 이번 말에 다른 주제가 있으면 앞 말을 보지 않는다
    both = said or "" if own else f"{said or ''} {prev or ''}"
    if cmd == "/연장":
        return not _OT_WORD.search(both)
    if cmd in CG.LEAVE_CMDS:
        return not _LV_WORD.search(both)
    return False


# v5.4c 카드 안내·버튼·'네' 안내, 대상을 다시 묻는 말: 카드가 실제로 나갔을 때만 서버 문장으로 한 번 남긴다
CARD_TALK = re.compile(r"확인\s*카드|카드를\s*띄|카드로\s*(준비|보여|띄|만들)|띄울까요|띄워\s*드릴|"
                       r"\[(실행|저장|확인|확정|입력|빼기|승인|반려|예|경비 내역으로 확정)\]\s*(을|를)?\s*(누르|눌러)|'네'\s*라고\s*답|\"네\"\s*라고\s*답|"
                       r"(제목|내용|품목|대상).{0,12}알려\s*주(시면|세요)|조회가\s*필요|(완료|삭제|취소|처리|진행|기록|저장|확정|입고|불출)할까요")
TOPIC = [(re.compile(r"^todo_"), chat_actions._TD), (re.compile(r"^event_"), chat_actions._EV), (re.compile(r"^leave_"), r"연차|휴가|반차"),
         (re.compile(r"^ot_"), r"연장|야근"), (re.compile(r"^expense_"), r"경비"), (re.compile(r"^approval_"), r"결재|기안|품의"),
         (re.compile(r"^stock_"), r"재고|입고|불출|출고|품목"), (re.compile(r"^(worklog|daily_report)"), chat_actions._LOG + r"|업무\s*기록"),
         (re.compile(r"^pjt_screen"), r"PJT|프로젝트"), (re.compile(r"^pjt_post"), r"스레드|쓰레드|대화방")]


def _sentences(s: str) -> list:
    return [p for p in re.split(r"(?<=[.!?다요])\s+|\n+", s or "") if p.strip()]


VERB = [(re.compile(r"_delete$"), r"지울|지우|지워|삭제|빼"), (re.compile(r"_(done|undone)$"), r"완료|끝|되돌"), (re.compile(r"_cancel$"), r"취소"),
        (re.compile(r"_edit$"), r"고칠|고쳐|수정|바꿀|바꿔"), (re.compile(r"^stock_"), r"입고|불출|출고|품목"),
        (re.compile(r"^expense_close$"), r"결재|확정|올려|올릴|모아"), (re.compile(r"^(worklog|daily_report)$"), r"기록|저장|작성|초안"),
        (re.compile(r"^approval_"), r"승인|반려|결재"), (re.compile(r"^pjt_screen"), r"등록|지시|발주|PJT"),
        (re.compile(r"^pjt_post"), r"올려|올릴|남겨|게시|공유")]


def _part_lookup(ctx, user, part, today, local):
    """서버가 알아듣는 조회 절(일정·투두·근무 등)을 조회해 답 한 덩이로. 없으면 ''."""
    call = CG.lookup_intent(part, today)
    if not call:
        return ""
    call, _ = _fix_call(call, part, today)
    _, out = _run_read(ctx, user, call, local, today, part)
    return CG.answer([(call["name"], out)], part)


def _fit_reply(clean: str, said: str, kinds: list, server: list, lookup=None) -> str:
    """최종 답을 이번 턴의 실제 카드·서버 결과에 맞춘다.
    - 모든 절이 확인 작업·서버 조회 종류면 서버 문장(카드 안내·대상 없음·안내)만 남긴다(앞 대화 주제·되묻기 없이).
    - 조회가 섞이면 모델 답에서 카드 안내·되묻기와 그 작업 주제 문장을 빼고 서버 문장을 붙인다.
    - 같은 문장은 한 번만."""
    server = list(dict.fromkeys(s for s in server if s))
    if not server:
        return clean
    parts = [p.strip() for p in chat_actions._SPLIT.split(said or "") if p and p.strip()] or [said]
    pure = all(chat_actions.detect(p) for p in parts) or \
        (not chat_actions.detect_all(said) and not CG.guess_topic(said))
    if pure:
        return "\n".join(server)
    acts = [k for k in kinds if k not in chat_actions.VIEWS]
    pairs = [(t, v) for k in acts for pat, t in TOPIC if pat.search(k) for vp, v in VERB if vp.search(k)]
    # 그 확인 작업을 말한 모델 문장(주제와 동작이 함께)만 뺀다: '오늘 일정은 없습니다'는 '내일 일정 지워 줘'의 일이 아니다
    keep = [s for s in _sentences(clean) if not CARD_TALK.search(s) and not CG.blocked(s)
            and not any(re.search(t, s, re.I) and re.search(v, s) for t, v in pairs)]
    body = " ".join(keep).strip()
    if not body and lookup:                                  # 모델이 조회 절을 답하지 않았으면 서버가 그 절을 조회
        body = "\n\n".join(x for x in (lookup(p) for p in parts if not chat_actions.detect(p)) if x).strip()
    rest = [s for s in server if s not in body]
    return "\n\n".join([body] + ["\n".join(rest)] if body else ["\n".join(rest)]).strip()


def _complete(ctx, user, said, today, local, clean, reads, shown, told=None):
    """v5.3 모델 답을 서버가 마무리한다. 카드·조회 이벤트를 내고, 마지막에 고친 답을 {"type":"text"} 로 낸다(저장은 하지 않음).
    1) 완료·삭제·취소·확정·기록 요청인데 확인 카드가 없으면 서버가 카드를 만든다(복합 문장의 빠진 쪽 포함). '지원하지 않습니다'는 지운다.
    2) '아래 양식'이라고 했는데 등록 양식이 없으면 문장에서 일정·시각·제목을 읽어 양식을 만든다. 못 만들면 '아래 양식' 문구를 빼고 빠진 것을 묻는다.
    3) '제안드릴게요'라고 했는데 휴가·연장 제안이 없으면 이번 문장으로 제안을 만든다(이전 턴의 날짜를 쓰지 않는다).
    4) 조회 질문인데 '조회하지 못했습니다'·'권한이 필요'·'탭에서 확인'으로 끝나거나 재고를 도구 없이 답했으면 서버가 조회해 그 결과로 답한다.
       빈 결과는 '없습니다'로, 실제 서버 오류(error)만 실패로 말한다.
    5) 일정 질문에는 근무시간 줄을 붙이지 않는다."""
    todo = [(k, p) for k, p in chat_actions.detect_all(said) if "act:" + k not in shown and not (k == "event_edit" and "entry" in shown)]
    views = [(k, p) for k, p in todo if k in chat_actions.VIEWS]       # v5.4b 조회 문장: 카드 없이 서버 조회 결과로 답한다
    todo = [(k, p) for k, p in todo if k not in chat_actions.VIEWS]
    vt = ""
    if views:                                                          # v5.4d 모델이 다른 확인 작업을 불렀어도 조회 절은 답한다
        vt = "\n\n".join(ev["text"] for ev in action_events(ctx, user, views, today, said) if ev["type"] == "text")
        if vt:
            shown.add("view")
            if not todo and not told:
                clean = vt
                vt = ""
    if todo:
        clean = " ".join(p for p in re.split(r"(?<=[.!?다요])\s+", clean or "") if p.strip() and not re.search(r"지원하지\s*않|아직\s*(처리|지원)|할\s*수\s*없|화면에서\s*(해|처리)", p)).strip()
    server = ([vt] if vt else []) + list(told or [])                     # 문장 앞쪽(조회 절)부터
    for ev in action_events(ctx, user, todo, today, said):     # v5.4 절마다 카드(복합 요청은 카드 각각)
        if ev["type"] == "text":
            server += ev["text"].split("\n")
        else:
            shown.add("action")
            yield ev
    if server and "entry" not in shown and "proposal" not in shown:     # v5.4c 답 글을 실제 카드·서버 결과에 맞춘다
        kinds = [k for k, _ in chat_actions.detect_all(said)] + [s[4:] for s in shown if s.startswith("act:")]
        clean = _fit_reply(clean, said, kinds, server, lambda p: _part_lookup(ctx, user, p, today, local))
        shown.add("fitted")
    full = None
    if "entry" not in shown and "proposal" not in shown and CG.REGISTER.search(said) and not re.search(r"연차|반차|휴가|연장|야근|출근|퇴근|외근|투두|할\s*일", said):
        full = CG.entry_from_text(said, today, entry_service.people_in(ctx, user, said))               # v5.4 날짜·시각·제목이 다 있으면 회의실·참석자를 묻지 말고 양식
        full = full if full and full.get("title") and full.get("start_time") and (full.get("date") or full.get("repeat")) else None
    if "entry" not in shown and (CG.CARD_CLAIM.search(clean or "") or full):
        inp = full or CG.entry_from_text(said, today, entry_service.people_in(ctx, user, said))
        r = entry_service.propose(ctx, user, inp, today) if inp else {}
        if r.get("entry"):
            shown.add("entry")
            yield {"type": "entry", "entry": r["entry"]}
            clean = ENTRY_GUIDE
        elif CG.CARD_CLAIM.search(clean or "") or not clean:
            ask = r.get("error") or (_ask_missing(r["missing"]) if r.get("missing") else "")
            clean = ask or "등록 양식을 만들지 못했습니다. 날짜·시각·제목을 함께 말해 주세요."
            fe = entry_service.form_event(r)
            if fe:                                                   # v5.5 빈칸 양식도 함께
                shown.update(("entry", "form"))
                yield fe
                clean += "\n\n" + FORM_GUIDE
    if "proposal" not in shown and "action" not in shown and CG.PROP_CLAIM.search(clean or ""):
        p = CG.proposal_from_text(said, today)
        if p:
            inp, _ = CG.fix_command({"command": p["command"], "args": p["args"], "summary": p["summary"]}, said, today)
            shown.add("proposal")
            yield {"type": "tool", "name": "propose_command", "input": inp}
    if not (shown - {"fitted", "acted"}):
        call = CG.lookup_intent(said, today)
        names = {n for n, _ in reads}
        if call and (CG.FAIL.search(clean or "") or CG.blocked(clean) or (call["name"] == "lookup_stock" and "lookup_stock" not in names)):   # v5.4d '조회 중·기다려 주세요'로 끝내지 않는다
            hit = [(n, o) for n, o in reads if n == call["name"]]
            if not hit:
                call, _ = _fix_call(call, said, today)
                _, out = _run_read(ctx, user, call, local, today, said)
                hit = [(call["name"], out)]
            clean = CG.answer(hit, said)
    if CG.schedule_only(said):
        clean = CG.strip_work(clean)
    yield {"type": "text", "text": clean or ""}


def stream(ctx, user, text, history, force_search=False, local=None, dashboard=False):
    """검증 후 이벤트 제너레이터를 돌려준다(잘못된 입력은 여기서 400).
    이벤트: meta · route · text · search · sources · note · proposal · search_offer · fallback · done
    force_search: 이미 일반 질문으로 분류된 답을 사용자가 [구글 검색]으로 다시 시킨 경우. 분류기를 다시 타지 않는다."""
    text = (text or "").strip()
    if not text:
        raise bad_request("메시지를 입력하세요.")
    st = ctx.settings
    truncated = len(text) > st.ai_paste_chars
    if dashboard:
        return _dash_events(ctx, user, text[:500])
    return _events(ctx, user, text[:st.ai_paste_chars], history, truncated, bool(force_search), my_info.clean_local(local))


# 기본 응답(규칙 기반)으로 답할 때 이유를 한 줄로 알려 준다(v4.60). 이유를 모르면 화면에 'AI가 고장' 으로만 보인다.
REASON_NOTE = {
    "disabled": "AI 연결이 없어 기본 응답(규칙 기반)으로 답합니다.",
    "limit": "오늘 AI 사용 한도에 도달해 기본 응답(규칙 기반)으로 답합니다.",
    "unavailable": "AI 응답을 받지 못해 기본 응답(규칙 기반)으로 답합니다. 잠시 후 다시 시도해 보세요.",
}


def _day_state(ctx, user, today) -> dict:
    """오늘 근태 상태(시스템 프롬프트와 같은 기준): 기본 응답도 같은 문맥을 본다."""
    d = att.day_view(ctx, user, today)
    live = [p for p in d["punches"] if p["status"] not in ("취소", "반려")]
    last = _last_record(ctx, user)
    b = lv.balance(ctx, user, today)
    pend = {l.get("group") or l["id"] for l in ctx.repo.find("leaves", {"uid": user["id"]}) if l.get("status") == "대기"}
    return {"open": bool(d["open"]), "leave": {"annual": b["annual_left"], "comp": b["comp_balance"], "pending": len(pend)},
            "recs": [{"kind": p["kind"], "hm": p["t"][11:16], "site": p.get("client") or p.get("site") or ""} for p in live],
            "last": {"d": last["t"][:10], "kind": last["kind"], "hm": last["t"][11:16], "site": last.get("client") or last.get("site") or ""} if last else None}


_PICK_HINT = {"투두": "완료·수정·삭제는 '○○ 투두 완료해 줘'처럼 말해 주세요(확인 카드 뒤 처리).",
              "캘린더": "고치거나 지우려면 '○○ 일정 수정해 줘'·'○○ 일정 지워 줘'처럼 말해 주세요(확인 카드 뒤 처리).",
              "경비": "빼려면 /경비 목록에서 [빼기]를 누르거나 '○○ 경비 빼 줘'라고 말해 주세요.",
              "휴가": "취소하려면 '○○ 휴가 신청 취소해 줘'처럼 말해 주세요(확인 카드 뒤 처리).",
              "재고": "입고·불출은 '○○ 3개 입고해 줘'처럼 말해 주세요."}


def _picked_reply(lp) -> str:
    """AI 없이 고른 항목(투두·일정·경비·휴가·재고): 그 줄을 구분 머리글과 함께 다시 보여 준다(새로 지어내지 않는다)."""
    head = next((h for k, h in CG.HEAD.items() if h.endswith(f"**{lp['kind']}**")), "")
    return (head + "\n" if head else "") + f"{lp['n']}. {lp['item']}\n" + _PICK_HINT.get(lp["kind"], "")


def _server_only(ctx, user, text, today, local=None):
    """v5.4 AI 없이(한도·장애·꺼짐) 서버가 문장만으로 할 수 있는 일: 확인 카드(완료·삭제·취소·수정·기록·일보·경비·결재·재고),
    일정 등록 양식(반복 포함), 조회(일정·투두·경비·재고·PJT·근무). 처리할 게 없으면 None. 저장은 하지 않는다."""
    texts, evs = [], []
    todo = chat_actions.detect_all(text)
    if todo:
        for ev in action_events(ctx, user, todo, today, text):
            (texts.append(ev["text"]) if ev["type"] == "text" else evs.append(ev))
        parts = [p for p in chat_actions._SPLIT.split(text) if p and p.strip() and not chat_actions.detect(p)]
        for p in parts:                                          # 복합 요청의 조회 쪽('…하고 오늘 일정 알려줘')
            call = CG.lookup_intent(p, today)
            if call:
                call, _ = _fix_call(call, p, today)
                _, out = _run_read(ctx, user, call, local, today, p)
                texts.insert(0, CG.answer([(call["name"], out)], p))
        return texts, evs
    if CG.REGISTER.search(text) and not re.search(r"연차|반차|휴가|연장|야근|출근|퇴근|외근|경비|재고|PJT", text, re.I):
        inp = CG.entry_from_text(text, today, entry_service.people_in(ctx, user, text)) or (None if chat_actions.is_query(text) else CG.todo_from_text(text))   # v5.5 투두 등록도 양식으로
        if inp:
            r = entry_service.propose(ctx, user, inp, today)
            if r.get("entry"):
                return (["아래 양식을 확인하고 [입력]을 누르거나 '입력'이라고 답해 주세요(항목은 [수정]이나 말로 고칠 수 있어요)."],
                        [{"type": "proposal", "proposal": {"entry": r["entry"], "summary": entry_service.summary(r["entry"])}}])
            miss = r.get("missing") or []
            f = entry_service.form_event(r)
            if miss and not f:
                return [_ask_missing(miss)], []
            if miss:                                                 # v5.5 묻는 말 + 받은 값을 채운 빈칸 양식
                return ([_ask_missing(miss) + "\n\n" + FORM_GUIDE],
                        [{"type": "proposal", "proposal": {"entry": f["entry"], "form": True, "missing": f["missing"], "summary": f["summary"]}}])
            if r.get("error"):
                return [r["error"]], []
    calls = CG.lookup_all(text, today)                               # v5.7c 구분이 둘 이상이면 구분마다(머리글을 나눠 답)
    if calls:
        call, _ = _fix_call(calls[0], text, today)
        inp = call.get("input") or {}
        past = chat_actions.is_query(text) and inp.get("topic") in ("punches", "week", "leave", "ot") and \
            (inp.get("from") or today) != today                      # v5.4b '지난주 금요일 퇴근 기록 보여줘'는 그날 기록으로
        if past or len(calls) > 1 or not re.search(r"연차|반차|휴가|연장|야근|출근|퇴근|외근|위치", text):
            reads = []
            for c in calls:                                          # v5.4c AI 없이 답할 때도 '서버 조회 허용' 설정을 따른다
                c, _ = _fix_call(c, text, today)
                reads.append((c["name"], _run_read(ctx, user, c, local, today, text)[1]))
            return [CG.answer(reads, text)], []
    return None


def _ask_missing(miss) -> str:
    """빠진 것만 자연스럽게 묻는다: '반복 끝 날짜와 시간을 알려 주세요.' (을(를) 같은 겹 조사 없이)"""
    from app.domain.josa import ask_list
    order = sorted(miss, key=lambda k: 0 if k == "repeat_until" else 1)
    s = ask_list([entry_service.LABEL.get(k, k) for k in order])
    if "repeat_until" in miss:
        s += " 반복은 끝나는 날이 있어야 만들 수 있어요. 예: '1월 말까지', '4주 동안'."
    return s


def _fallback_events(ctx, user, text, today, reason, local=None):
    try:
        state = _day_state(ctx, user, today)
    except Exception:
        state = None
    try:
        got = _server_only(ctx, user, text, today, local)
    except Exception:                                            # 서버 보완이 실패해도 기본 응답은 낸다
        got = None
    if got:
        texts, evs = got
        if REASON_NOTE.get(reason):
            yield {"type": "note", "text": REASON_NOTE[reason]}
        yield {"type": "text", "text": "\n\n".join(t for t in texts if t)}
        yield from evs
        return
    r = fallback.reply(text, today, state)
    pr = r["proposal"]
    day = (pr["args"].split() or [""])[0] if pr and "~" not in pr["args"] else ""
    if pr and pr["command"] in ("/연차", "/오전반차", "/오후반차", "/보상휴가") and is_date(day) and not is_workday(day, _holidays(ctx)):
        r = {"reply": f"{followup.label(day)}은 휴일(주말·공휴일)이라 휴가를 쓸 수 없습니다. 다른 날짜를 알려 주세요.", "proposal": None}
    if REASON_NOTE.get(reason):
        yield {"type": "note", "text": REASON_NOTE[reason]}
    if not r["proposal"] and CG.guess_topic(text) in ("leave", "ot") and (chat_actions.is_query(text) or CG.ASK.search(text)) and r["reply"]:
        r = {**r, "reply": CG.HEAD["leave"] + "\n" + r["reply"]}       # v5.7c 휴가·연장 조회 답도 구분 머리글
    yield {"type": "text", "text": r["reply"]}
    if r["proposal"]:
        yield {"type": "proposal", "proposal": r["proposal"]}
    elif followup.asks_date(r["reply"]):
        yield {"type": "date_pick", "pick": followup.picker_for(text + " " + r["reply"], today, _holidays(ctx))}


def external_notice(ai) -> str:
    """내부 데이터 분석 답에 붙이는 처리 안내(실제로 답한 연결 이름을 표시)."""
    head = (f"[외부 처리 안내] 이 답변은 {hub.notice_target(ai)}로 처리되었습니다. " if hub.is_external(ai)
            else f"[사내 처리 안내] 이 답변은 {hub.notice_target(ai)}에서 처리되었습니다. ")
    return head + EXTERNAL_NOTICE_BODY


EXTERNAL_NOTICE_BODY = ("보낸 내용: 질문 문장, 집계값(평균·표준편차·상관계수 등), 조직명과 기간. "
                   "보내지 않은 내용: 개인 이름·사번·위치 좌표·원본 근태 기록·매출 원본. "
                   "보안 처리: 역할 범위 밖 데이터는 서버에서 차단하고, 5명 미만 집계는 내지 않으며, "
                   "회사 기록에는 질문 원문 없이 호출 횟수·토큰만 남기고, API 키는 서버에서만 사용합니다. "
                   "외부 서비스의 보관·학습 정책은 API 약관을 따르며, 운영 전 법무 확인이 필요합니다.")


def _internal_events(ctx, user, text, history, today, ai):
    """내부 데이터 분석: 모델이 analyze_data 로 집계·통계를 요청하면 서버가 역할 범위 안의 집계값만 돌려준다.
    propose_command 는 제안만 접수한다(실행하지 않음). 한 요청은 최대 4번 왕복한다."""
    uid = user["id"]
    msgs = guard.build_messages(history, text, ctx.settings.ai_history, ctx.settings.ai_max_chars)
    system = prompts.INTERNAL.format(today=today, dow=prompts.DOW[dow_of(today)])
    tools = [ANALYZE_TOOL, TOOLS[0]]
    proposal, answer = None, ""
    if ai is None:
        yield {"type": "text", "text": "사내 데이터 분석에 쓸 AI 연결이 없습니다. 소유자가 [설정 > AI·MCP 연결 > AI 연결]에서 '사내 데이터 분석' 작업에 사내 데이터 전송을 허용한 연결을 배정해야 합니다."}
        return
    try:
        for _ in range(4):
            r = ai.complete(system, msgs, tools, 900)
            u = r.get("usage") or {}
            usage.add_tokens(ctx, uid, "internal", int(u.get("input_tokens", 0) or 0), int(u.get("output_tokens", 0) or 0))
            uses = r.get("tool_uses") or []
            if not uses:
                answer = r.get("text") or ""
                break
            msgs.append({"role": "assistant", "content": r.get("blocks") or []})
            results = []
            for tu in uses:
                if tu.get("name") == "analyze_data":
                    out = analysis_service.analyze(ctx, user, tu.get("input") or {})
                elif tu.get("name") == "propose_command":
                    proposal = guard.clean_proposal({"name": "propose_command", "input": tu.get("input") or {}}) or proposal
                    out = {"ok": True, "note": "제안으로 접수됨. 사용자가 [실행]을 눌러야 처리됩니다."}
                else:
                    out = {"error": "알 수 없는 도구입니다."}
                results.append({"type": "tool_result", "tool_use_id": tu.get("id"), "content": json.dumps(out, ensure_ascii=False)})
            msgs.append({"role": "user", "content": results})
    except AIError as e:
        _ai_fail(ctx, user["id"], ai, "분석", e)
        yield {"type": "error", "message": "데이터 분석을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요."}
        return
    yield {"type": "text", "text": answer.strip() or "분석 결과를 만들지 못했습니다. 질문을 조금 더 구체적으로 해 주세요."}
    yield {"type": "note", "text": external_notice(ai)}
    proposal, bad = _enrich(ctx, user, proposal)
    if bad:
        yield {"type": "text", "text": "\n\n" + bad}
    if proposal:
        yield {"type": "proposal", "proposal": proposal}


def _dash_events(ctx, user, text):
    """본인 대시보드 요청: AI 는 주제·기간만 고르고(도구 1회) 화면이 /me/dashboard 로 숫자를 받는다. AI 를 못 쓰면 규칙으로 고른다."""
    uid, today = user["id"], ctx.clock.today()
    ai, reason, picked = hub.client(ctx, "chat"), None, None
    if ai is None:
        reason = "disabled"
    elif not usage.reserve(ctx, uid)[0]:
        reason = "limit"
    else:
        try:
            r = ai.complete(prompts.DASH.format(today=today, dow=prompts.DOW[dow_of(today)]), [{"role": "user", "content": text}], [my_dash.TOOL], 300)
            u = r.get("usage") or {}
            usage.add_tokens(ctx, uid, "dashboard", int(u.get("input_tokens", 0) or 0), int(u.get("output_tokens", 0) or 0))
            t = r.get("tool") or {}
            picked = t.get("input") if t.get("name") == "make_dashboard" else None
        except AIError as e:
            _ai_fail(ctx, uid, ai, "대시보드", e)
            reason = "unavailable"
    spec = my_dash.choose(text, picked, today)
    yield {"type": "meta", "mode": "fallback" if reason else "claude", "reason": reason, "usage": usage.get(ctx, uid), "notice": None}
    yield {"type": "route", "route": "system"}
    if reason:
        yield {"type": "note", "text": REASON_NOTE[reason]}
    yield {"type": "dashboard", "spec": spec}
    by = hub.used_conn(ai) if ai is not None and not reason else None
    yield {"type": "done", "usage": usage.get(ctx, uid), "truncated": False, "route": "system", "by": hub.label(by) if by else None}


def _holidays(ctx) -> set:
    try:
        return {h["d"] for h in ctx.repo.find("holidays") if h.get("d")}
    except Exception:
        return set()


def _prev_user(history) -> str:
    """직전 사용자 말(이번 말에 날짜가 없을 때 상대 날짜를 거기서 찾는다)."""
    for h in reversed(history or []):
        if h.get("role") != "assistant" and str(h.get("text") or "").strip():
            return str(h["text"])[:300]
    return ""


EDIT_MARK = re.compile(r"\[일정 수정 카드 · 실행 전\] id=(\S+)")
_EDIT_ATTR = re.compile(r"참석|함께할|조직도|회의실|룸\b|룸(에|으로|로|을|도)|호기|라라|베란다|휴게실|탈건|에어(에|로|으로|룸)?\b")
_EDIT_MORE = re.compile(r"\d{1,2}\s*시|날짜|제목|옮겨|바꿔|변경|미뤄|당겨|추가|빼|넣어|지정|예약")
_OTHER_TOPIC = re.compile(r"투두|할\s*일|연차|반차|휴가|연장|야근|경비|재고|출근|퇴근|외근|업무\s*기록|일보|결재|PJT|새\s*일정|새로|등록|만들어", re.I)


def _edit_follow(ctx, user, text, history, today):
    """v5.5b 열린 일정 수정 카드(화면이 이력에 '[일정 수정 카드 · 실행 전] id=…' 줄로 넣음)에 이어진 말:
    참석자·회의실·날짜·시각·제목 → 새 등록이 아니라 그 일정의 수정 카드를 다시 낸다.
    카드가 없어도 '내부미팅 참석자에 김서연 추가해 줘'·'회의실을 그린룸으로 예약해 줘'는 저장된 일정 수정으로 받는다. 저장은 하지 않는다."""
    t = text or ""
    if _OTHER_TOPIC.search(t) or chat_actions.is_query(t) or chat_actions.detect(t) not in (None, "event_edit"):
        return None
    eid = ""
    for h in reversed(history or []):
        m = EDIT_MARK.search(h.get("text") or "")
        if m:
            eid = m.group(1)
            break
        if h.get("role") == "assistant" and "[등록 양식" in (h.get("text") or ""):
            break                                            # 더 최근에 등록 양식이 열려 있으면 그쪽(모델·등록 흐름)
    if eid and (_EDIT_ATTR.search(t) or _EDIT_MORE.search(t)):
        inp = {"kind": "event_edit", "id": eid}
    elif chat_actions.detect(t) == "event_edit" and _EDIT_ATTR.search(t):
        inp = {"kind": "event_edit"}
    else:
        return None
    r = chat_actions.resolve(ctx, user, inp, today, t)
    if not r.get("action"):
        return [r.get("none") or r.get("error") or "고칠 일정을 찾지 못했습니다."], []
    a = r["action"]
    line = chat_actions.guide("event_edit", a["title"], bool(a.get("blank")))
    if re.search(r"조직도|참석|함께할", t) and not any((i.get("patch") or {}).get("people") for i in a["items"]):
        line += " 함께할 사람은 카드의 [조직도에서 선택]으로 고를 수 있어요."
    if re.search(r"회의실", t) and not any((i.get("patch") or {}).get("room") for i in a["items"]):
        line += " 회의실은 카드 목록에서 고르세요(같은 시간에 잡힌 회의실은 [실행] 때 막습니다)."
    return [line], [{"type": "action", "action": a}]


def _events(ctx, user, text, history, truncated, force_search=False, local=None):
    st, today = ctx.settings, ctx.clock.today()
    uid = user["id"]
    used = []                                  # 이번 답에 쓴 클라이언트들 → 실제로 답한 연결 이름(done.by)
    def done(route):
        by = next((hub.label(c) for a in reversed(used) if (c := hub.used_conn(a))), None)
        return {"type": "done", "usage": usage.get(ctx, uid), "truncated": truncated, "route": route, "by": by}

    # '12월 18일'·'연차'처럼 직전 휴가 되묻기의 답은 모델이 새 질문으로 끊지 않게 규칙으로 잇는다.
    hit = None if force_search else followup.resolve(text, history, today, _holidays(ctx))
    if hit:
        yield {"type": "meta", "mode": "claude", "reason": None, "usage": usage.get(ctx, uid), "notice": None}
        yield {"type": "route", "route": "system"}
        yield {"type": "text", "text": hit["reply"]}
        if hit.get("pick"):
            yield {"type": "date_pick", "pick": hit["pick"]}
        if hit.get("proposal"):
            yield {"type": "proposal", "proposal": hit["proposal"]}
        yield done("system")
        return
    fx = None if force_search else _edit_follow(ctx, user, text, history, today)    # v5.5b 열린 일정 수정에 이어진 말은 그 일정 수정으로
    if fx:
        mode = "claude" if hub.client(ctx, "chat") else "fallback"
        yield {"type": "meta", "mode": mode, "reason": None if mode == "claude" else "disabled", "usage": usage.get(ctx, uid), "notice": None}
        yield {"type": "route", "route": "system"}
        yield {"type": "text", "text": "\n".join(fx[0])}
        yield from fx[1]
        yield done("system")
        return

    ai = hub.client(ctx, "chat")
    lp = None if force_search else list_pick.resolve(text, history)      # v5.7c 앞 답 목록에서 '1번'·이름으로 고름 → 그 항목으로 앞 질문을 다시
    if lp and (lp.get("reply") or (ai is None and lp["kind"] not in ("PJT", ""))):
        yield {"type": "meta", "mode": "claude" if ai else "fallback", "reason": None if ai else "disabled", "usage": usage.get(ctx, uid), "notice": None}
        yield {"type": "route", "route": "system"}
        yield {"type": "text", "text": lp.get("reply") or _picked_reply(lp)}
        yield done("system")
        return
    if lp:
        text = lp["said"]
    if ai is None:
        yield {"type": "meta", "mode": "fallback", "reason": "disabled", "usage": usage.get(ctx, uid), "notice": None}
        yield from _fallback_events(ctx, user, text, today, "disabled", local)
        yield done("system")
        return
    ok, first = usage.reserve(ctx, uid)
    if not ok:
        notice = usage.limit_notice(ctx, uid) if first else None
        yield {"type": "meta", "mode": "fallback", "reason": "limit", "usage": usage.get(ctx, uid), "notice": notice}
        yield from _fallback_events(ctx, user, text, today, "limit", local)
        yield done("system")
        return
    used.append(ai)
    yield {"type": "meta", "mode": "claude", "reason": None, "usage": usage.get(ctx, uid), "notice": None}

    msgs = guard.build_messages(history, text, st.ai_history, st.ai_max_chars)
    route = "general" if force_search else _classify(ctx, ai, text, history, uid)             # 수동 검색은 이미 일반 질문. 분류기를 다시 타지 않는다
    general = route == "general"
    yield {"type": "route", "route": route}
    if not force_search and route == "general" and _prev_route(history) != "general" and _short_question(text):   # 이어지는 질문·인사에는 붙이지 않는다
        yield {"type": "note", "text": SHORT_NOTE}
    if route == "internal":                                                            # 1순위: 내부 데이터 분석(도구 호출, 집계값만)
        an = hub.client(ctx, "analysis")
        used.append(an)
        yield from _internal_events(ctx, user, text, history, today, an)
        yield done("internal")
        return
    emitted, proposal, spoken = False, None, ""
    try:
        for ev in ([] if general else ai.stream(prompts.OTHER, msgs, None, 600) if route == "other"
                   else _system_rounds(ctx, user, ai, _system(ctx, user, today), msgs, local, today, text, _prev_user(history))):   # 2단계(시스템): 답·조회 후 답·명령 제안 / (기타): 가벼운 답
            if ev["type"] == "usage":
                usage.add_tokens(ctx, uid, route, ev["in"], ev["out"])
            elif ev["type"] == "text":
                spoken += ev["text"]
                emitted = True
                yield ev
            elif ev["type"] == "tool" and ev["name"] == "propose_command":
                proposal = guard.clean_proposal(ev)
            elif ev["type"] == "entry":                                # v4.96 일정·투두 등록 양식(저장은 사용자가 [입력])
                proposal = ({"entry": ev["entry"], "form": True, "missing": ev["missing"], "summary": ev["summary"]} if ev.get("form")
                            else {"entry": ev["entry"], "summary": entry_service.summary(ev["entry"])})   # v5.5 빈칸 양식
            elif ev["type"] in ("dashboard", "action"):              # v5.3 action: 완료·삭제·취소·확정·기록 확인 카드
                yield ev
    except AIError as e:
        _ai_fail(ctx, uid, (used[-1] if used else ai), "답변", e)
        if not emitted:
            yield {"type": "fallback", "reason": "unavailable"}
            yield from _fallback_events(ctx, user, text, today, "unavailable", local)
        else:
            yield {"type": "error", "message": "응답이 중간에 끊겼습니다. 다시 시도해 주세요."}
        yield done("system")
        return

    if general:                                                                        # 2단계(일반): 웹 검색 → 분석 → 대응 방안
        got, pre, searched, search_blocked, failed = False, False, False, False, False
        buf, held = "", True            # 첫 문단은 잠시 모았다가, 예고·서두 문장("I'll answer…", "검색해 보겠습니다")이면 버린다
        chart = bool(prompts.CHART_WORDS.search(text) or any(prompts.CHART_WORDS.search(h.get("text") or "") for h in (history or [])[-2:] if h.get("role") == "user"))
        system = prompts.build_general(today, dow_of(today), _region(ctx, user), chart)   # 차트 규칙은 차트를 부탁할 때만
        if force_search:
            system += prompts.FORCE_SEARCH
        # 수동 검색은 도구 사용을 강제한다. tool_choice 를 거절하면 도구만 남기고 한 번 더 호출한다.
        plan = _web_plan(text, history, force_search)          # 최신 정보가 필요할 때만 검색(v4.55)
        web_tool = WEB_TOOL_DEEP if plan == "deep" else WEB_TOOL   # 평소 1회, 직접 요청하면 깊게(최대 4회)
        if plan:
            plans = [([web_tool], {"type": "any"} if force_search else None), (None, None)]
            if force_search:
                plans.insert(1, ([web_tool], None))
        else:
            plans = [(None, None)]
            system += prompts.NO_SEARCH
        web_ai = hub.client(ctx, "web")
        used.append(web_ai)
        if web_ai is None:
            plans = []
            yield {"type": "text", "text": "외부 검색 질문에 쓸 AI 연결이 배정되어 있지 않습니다. 소유자에게 [설정 > AI·MCP 연결 > AI 연결] 확인을 요청하세요."}
            got = search_blocked = True
        for tools, choice in plans:
            try:
                for ev in web_ai.stream(system, msgs, tools, GENERAL_MAX_TOKENS, tool_choice=choice):
                    if ev["type"] == "usage":
                        usage.add_tokens(ctx, uid, "general", ev["in"], ev["out"])
                    elif ev["type"] in ("search", "sources", "search_error"):
                        if ev["type"] == "search" and not searched:
                            searched = True
                            buf = ""                      # 검색 전에 모아 둔 예고 문장은 버린다
                            if pre:                       # 이미 화면에 나간 예고 문장도 지운다
                                yield {"type": "reset"}
                                got = pre = False
                        yield ev
                    elif ev["type"] == "text":
                        if held:
                            buf += ev["text"]
                            out = _release(buf)
                            if out is None:
                                continue                  # 첫 문단이 끝날 때까지 기다림
                            held, buf = False, ""
                            if not out:
                                continue
                            ev = {"type": "text", "text": out}
                        got = True
                        pre = pre or not searched
                        yield ev
                if held and buf.strip():                  # 답이 한 문단뿐이면 서두 판정 없이 그대로 보낸다
                    got = True
                    yield {"type": "text", "text": _release(buf, final=True)}
                break
            except AIError as e:
                if held and buf.strip():                  # 끊기기 전에 모아 둔 답은 버리지 않고 보낸다
                    got, held = True, False
                    yield {"type": "text", "text": _release(buf, final=True)}
                    buf = ""
                if tools and not got and e.status in (400, 403, 404):
                    if choice:                            # 강제 옵션만 거절된 경우: 도구는 유지하고 다시 호출
                        continue
                    search_blocked = True                 # 웹 검색을 쓸 수 없는 계정/설정 → 검색 없이 재시도
                    yield {"type": "note", "text": "웹 검색을 사용할 수 없어 일반 지식으로 답합니다."}
                    continue
                failed = True
                yield ({"type": "error", "message": "응답이 중간에 끊겼습니다. 다시 시도해 주세요."} if got else
                       {"type": "error", "message": "일반 질문 답변을 만들지 못했습니다. 잠시 후 다시 시도해 주세요."})
                break
        if not got and not failed:
            yield {"type": "text", "text": "답변을 만들지 못했습니다. 같은 질문을 다시 보내 주세요."}
        if got and not searched and not search_blocked and not force_search:
            yield {"type": "search_offer", "query": text}
        yield done("general")
        return

    proposal, bad = _enrich(ctx, user, proposal)
    if bad:
        yield {"type": "text", "text": ("\n\n" if emitted else "") + bad}
        emitted = True
    if not emitted:
        yield {"type": "text", "text": (f"{proposal['summary']}. {FORM_GUIDE}" if proposal and proposal.get("form")
                                        else f"{proposal['summary']} — 아래 [{'입력' if proposal.get('entry') else '실행'}]을 눌러 주세요." if proposal
                                        else "응답을 만들지 못했어요. 다시 말씀해 주세요.")}
    if route == "system" and not proposal and followup.asks_date(spoken):
        yield {"type": "date_pick", "pick": followup.picker_for(spoken, today, _holidays(ctx))}
    if proposal:
        yield {"type": "proposal", "proposal": proposal}
    yield done(route)


def handle(ctx, user, text, history, force_search=False, local=None) -> dict:
    """스트리밍 이벤트를 모아 한 번에 돌려주는 형태(테스트·비스트리밍 클라이언트용)."""
    out = {"mode": "claude", "reason": None, "reply": "", "proposal": None, "usage": None, "notice": None, "truncated": False,
           "route": "system", "sources": [], "searches": [], "notes": [], "search_offer": None, "by": None, "date_pick": None, "dashboard": None, "actions": []}
    for ev in stream(ctx, user, text, history, force_search, local):
        t = ev["type"]
        if t == "meta":
            out.update(mode=ev["mode"], reason=ev["reason"], notice=ev["notice"])
        elif t == "fallback":
            out.update(mode="fallback", reason=ev["reason"])
        elif t == "text":
            out["reply"] += ev["text"]
        elif t == "reset":
            out["reply"] = ""
        elif t == "route":
            out["route"] = ev["route"]
        elif t == "proposal":
            out["proposal"] = ev["proposal"]
        elif t == "date_pick":
            out["date_pick"] = ev["pick"]
        elif t == "dashboard":
            out["dashboard"] = ev["spec"]
        elif t == "action":
            out["actions"].append(ev["action"])
        elif t == "sources":
            out["sources"] += [s for s in ev["items"] if s not in out["sources"]]
        elif t == "search":
            out["searches"].append(ev["query"])
        elif t == "search_offer":
            out["search_offer"] = ev.get("query")
        elif t == "note":
            out["notes"].append(ev["text"])
        elif t == "error":
            out["reply"] += ("\n" if out["reply"] else "") + ev["message"]
        elif t == "done":
            out.update(usage=ev["usage"], truncated=ev["truncated"], route=ev["route"], by=ev.get("by"))
    return out
