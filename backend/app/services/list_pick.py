"""v5.7c my AI 조회 목록에서 고른 뒤 이어서 묻기.
마지막 my AI 답의 번호 목록('1. …')과 그 목록을 부르게 한 질문을 대화 기록(history)에서 읽는다(서버에 따로 저장하지 않는다).
다음 말이 '1번'·'첫 번째'·목록에 있는 이름·코드이면 그 항목을 대상으로 앞 질문을 다시 묻는 문장으로 바꾼다.
번호가 목록 밖이면 목록을 다시 보여 주고 번호를 묻는다(없는 항목을 지어내지 않는다). 조회 문장으로 바꿀 뿐 저장은 하지 않는다."""
import re

LOOKBACK = 4            # 최근 my AI 답 몇 개 안의 번호 목록까지 본다(고른 뒤 상세 답이 끼어도 다시 고를 수 있게)
_ITEM = re.compile(r"^\s*(\d{1,2})[.)]\s+(.+?)\s*$")
_HEAD = re.compile(r"^\s*(\S{1,3})\s*\*\*(투두|캘린더|경비|휴가|PJT|재고)\*\*")
_PICK_NO = re.compile(r"^\s*(\d{1,2})\s*번(?:째)?\s*(?:으로|이요|요|거|것|꺼|프로젝트|항목)?\s*(?:보여\s*줘|알려\s*줘|줘)?\s*[.!?？]*\s*$")
_ORD = {"첫": 1, "한": 1, "두": 2, "둘": 2, "세": 3, "셋": 3, "네": 4, "넷": 4, "다섯": 5, "여섯": 6, "일곱": 7, "여덟": 8, "아홉": 9, "열": 10}
_PICK_ORD = re.compile(r"^\s*(첫|한|두|둘|세|셋|네|넷|다섯|여섯|일곱|여덟|아홉|열)\s*(?:번\s*)?째\s*(?:거|것|꺼|프로젝트|항목)?\s*(?:으로|요|보여\s*줘|알려\s*줘)?\s*[.!?？]*\s*$")
_LISTY = re.compile(r"목록|리스트|보자|보여|뭐\s*있|있어|알려|현황|조회")
_CONTROL = re.compile(r"^\s*(네|예|응|넵|아니(오|요)?|취소|입력|실행|확인|좋아|그래|올리기|저장|승인|반려|빼기)\s*[.!?]*\s*$")
PJT_CODE = re.compile(r"PJT-\d{4}-\d{3,}", re.I)


def _plain(s: str) -> str:
    return re.sub(r"\*\*|__|`", "", s or "").strip()


def _nk(s: str) -> str:
    return re.sub(r"[\s\[\]()#·.,'\"*]", "", s or "").lower()


def last_list(history):
    """마지막 my AI 답의 번호 목록 → (항목들, 구분, 그 앞 사용자 질문). 없으면 None."""
    hist = list(history or [])
    seen = 0
    for i in range(len(hist) - 1, -1, -1):
        h = hist[i] or {}
        if h.get("role") != "assistant":
            continue
        seen += 1
        if seen > LOOKBACK:
            return None
        items, kind = [], ""
        for ln in str(h.get("text") or "").split("\n"):
            hm = _HEAD.match(ln)
            if hm:
                kind = hm.group(2)
            m = _ITEM.match(ln)
            if m:
                items.append({"n": int(m.group(1)), "text": _plain(m.group(2)), "kind": kind})
        if not items:
            continue                                        # 고른 뒤의 상세 답('- ' 줄)을 지나 앞의 번호 목록으로
        q = next((str((hist[j] or {}).get("text") or "") for j in range(i - 1, -1, -1)
                  if (hist[j] or {}).get("role") == "user" and not _picked_no(str((hist[j] or {}).get("text") or ""))), "")
        return items, q
    return None


def _label(it) -> str:
    """'PJT-2026-014 통합 ERP 고도화 · 진행 · 개발 · 예산 82%' → 앞 덩어리."""
    return it["text"].split(" · ")[0].strip()


def _picked_no(text: str):
    m = _PICK_NO.match(text or "")
    if m:
        return int(m.group(1))
    m = _PICK_ORD.match(text or "")
    if m:
        return _ORD[m.group(1)]
    return None


def resolve(text: str, history) -> dict | None:
    """{'said': 바꾼 문장, 'item': 고른 줄, 'kind': 구분, 'prev': 앞 질문} | {'reply': 다시 묻는 말} | None"""
    got = last_list(history)
    if not got:
        return None
    items, prev = got
    no = _picked_no(text)
    it = None
    if no is not None:
        ns = [x["n"] for x in items]
        if len(set(ns)) < len(ns):                       # v5.7e 프로젝트마다 1부터 다시 매긴 예전 답: 'N번' = 화면의 N번째 줄
            it = items[no - 1] if 0 < no <= len(items) else None
        else:
            it = next((x for x in items if x["n"] == no), None)
        if not it:
            lines = "\n".join(f"{x['n']}. {x['text']}" for x in items[:12])
            return {"reply": f"{no}번은 목록에 없습니다. 아래 번호 중에서 골라 주세요.\n{lines}"}
    else:
        t = _nk(text)
        if not t or len(text or "") > 30 or len(t) < 2 or _CONTROL.match(text or ""):
            return None
        hits = [x for x in items if t == _nk(_label(x)) or (len(t) >= 2 and t in _nk(_label(x)))
                or (PJT_CODE.search(text or "") and PJT_CODE.search(text).group(0).upper() in x["text"].upper())]
        if len(hits) != 1:
            return None
        it = hits[0]
    label = _label(it)
    kind = it["kind"] or ("PJT" if PJT_CODE.search(it["text"]) else "")
    if kind == "PJT" and label.startswith("#"):         # 스레드 목록에서 고름 → 그 줄의 프로젝트·스레드 내용
        code = PJT_CODE.search(it["text"])               # v5.7e 줄에 적힌 프로젝트 코드로 프로젝트를 정한다('# 전체'는 프로젝트마다 있다)
        said = (f"{code.group(0)} " if code else "") + f"{label.lstrip('# ').strip()} 스레드에 무슨 대화가 있었어?"
    elif kind == "PJT":
        code = PJT_CODE.search(it["text"])
        target = f"{code.group(0)} {label.replace(code.group(0), '').strip()}" if code else label
        ask = prev if prev and not _LISTY.search(prev) else "프로젝트 현황 자세히 알려줘"
        ask = re.sub(r"(어떤|무슨|어느)\s*프로젝트(의|에)?", "", ask).strip() or "프로젝트 현황 자세히 알려줘"
        said = f"{target} {ask}" if "프로젝트" in ask or "PJT" in ask.upper() else f"{target} 프로젝트 {ask}"
    else:
        said = f"앞 목록의 {it['n']}번 '{it['text']}'에 대해 알려줘" + (f"(앞 질문: {prev})" if prev else "")
    return {"said": said, "item": it["text"], "n": it["n"], "kind": kind, "prev": prev}
