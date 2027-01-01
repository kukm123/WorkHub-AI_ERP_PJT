"""v5.8 계약서 양식(순수 함수·상수).
- 표준 근로계약서: 고용노동부 '근로계약서' 안내 페이지(https://www.moel.go.kr/mainpop2.do)의 「표준근로계약서(작성방법)」 항목 1~11 과
  사업주·근로자 칸. 7·9·10·11 의 문구는 그 페이지 문구를 그대로 옮겼다(2027-01-01 확인).
  2025년 개정 표준근로계약서(hwp, 2025-03-07 게시)는 파일을 읽지 못했다. 게시글에는 "내용은 종전과 동일함"이라고 적혀 있다.
  배포 전에 고용노동부 최신 양식 파일과 다시 대조할 것. 양식에 없는 조항은 넣지 않는다.
- 프리랜서 계약서: 법정 표준 양식이 없으므로 입력 항목과 일반 참고 조항(FREE_CLAUSES, 법률 자문 아님)을 둔다.
  조항은 새 계약서에 미리 채워지고 회사가 고쳐 쓴다. 계약서에는 고친 문구(clauses)가 그대로 들어간다.
- 년급: 기본은 12로 나눠 매월 지급. 계약서에서 13·15 등으로 나누면 12 초과분(회분)을 몇 월에 몇 회분 줄지(plan)와 방법(note)을 적는다.
"""

LABOR, FREE = "labor", "free"
KIND_NAME = {LABOR: "표준 근로계약서", FREE: "프리랜서 계약서"}
DRAFT, ISSUED, ACKED, ENDED = "작성 중", "교부", "본인 확인", "종료"
STATUSES = (DRAFT, ISSUED, ACKED, ENDED)

LABOR_BASES = {"hour": "시급", "day": "일급", "week": "주급", "month": "월급", "year": "년급"}
FREE_BASES = {"hour": "시간 단위", "day": "일 단위", "week": "주 단위", "month": "월 단위", "lump": "건 단위 총액"}
DOW_NAME = ["일", "월", "화", "수", "목", "금", "토"]

# 고용노동부 표준근로계약서 문구(그대로)
MOEL_SOURCE = "고용노동부 「표준근로계약서(작성방법)」 https://www.moel.go.kr/mainpop2.do (2027-01-01 확인)"
MOEL_PREAMBLE = "{employer}(이하 “사업주”라 함)과(와) {worker}(이하 “근로자”라 함)은 다음과 같이 근로계약을 체결한다."
MOEL_PERIOD_NOTE = "※ 근로계약기간을 정하지 않는 경우에는 “근로개시일”만 기재"
MOEL_LEAVE = "연차유급휴가는 근로기준법에서 정하는 바에 따라 부여함"
MOEL_ISSUE = "사업주는 근로계약을 체결함과 동시에 본 계약서를 사본하여 근로자의 교부요구와 관계없이 근로자에게 교부함(근로기준법 제17조 이행)"
MOEL_DUTY = "사업주와 근로자는 각자가 근로계약, 취업규칙, 단체협약을 지키고 성실하게 이행하여야 함"
MOEL_ETC = "이 계약에 정함이 없는 사항은 근로기준법령에 의함"
MOEL_HEADINGS = ["1. 근로계약기간", "2. 근무 장소", "3. 업무의 내용", "4. 소정근로시간", "5. 근무일/휴일", "6. 임금", "7. 연차유급휴가",
                 "8. 사회보험 적용여부", "9. 근로계약서 교부", "10. 근로계약, 취업규칙 등의 성실한 이행의무", "11. 기타"]
INSURANCE = [("emp", "고용보험"), ("ind", "산재보험"), ("pension", "국민연금"), ("health", "건강보험")]
PAY_METHOD = {"direct": "근로자에게 직접지급", "account": "근로자 명의 예금통장에 입금"}
PAY_CYCLE = {"month": "매월", "week": "매주", "day": "매일"}

ACK_NOTE = "워크허브 안의 '내용 확인' 기록입니다. 법적 전자서명이 아닙니다."
WITHHOLD_NOTE = "원천징수 대상 표시용 메모입니다. 세액은 계산하지 않습니다."
CLAUSE_NOTE = "일반 참고 문구입니다(법률 자문 아님). 회사 사정에 맞게 고치고, 계약 전에 검토하세요."

# 프리랜서(업무위탁) 계약 일반 참고 조항 — 새 계약서에 미리 채우고 회사가 고친다
FREE_CLAUSES = """제1조(목적) 이 계약은 회사가 프리랜서에게 위 '업무 범위'의 업무를 맡기고, 프리랜서가 이를 독립적으로 수행하는 데 필요한 사항을 정한다.
제2조(업무 수행의 독립성) 프리랜서는 자신의 판단과 책임으로 업무 수행 방법·순서·시간을 정한다. 회사는 업무 결과와 일정에 관한 요청 외에 업무 수행 과정을 지휘·감독하지 않는다.
제3조(성실 수행) 프리랜서는 계약 기간 안에 업무를 성실히 수행하고, 일정에 지장이 생기면 지체 없이 회사에 알린다.
제4조(보수와 지급) 회사는 위 '보수'와 '지급 조건'에 따라 보수를 지급한다. 검수 뒤 지급으로 정한 경우 회사는 결과물을 받은 날부터 정한 기간 안에 검수 결과를 알린다.
제5조(비용) 업무 수행에 드는 비용은 프리랜서가 부담한다. 다만 회사가 미리 서면(전자 문서 포함)으로 승인한 비용은 회사가 부담한다.
제6조(비밀유지) 프리랜서는 업무 중 알게 된 회사와 고객의 정보를 계약 기간 중과 계약이 끝난 뒤에도 회사의 동의 없이 제3자에게 알리거나 업무 외 목적으로 쓰지 않는다. 계약이 끝나면 받은 자료를 돌려주거나 파기한다.
제7조(결과물의 권리) 결과물에 관한 권리의 귀속은 '기타 특약'에 정한 바에 따르고, 정함이 없으면 보수를 모두 지급한 때 회사에 귀속하는 것으로 한다. 프리랜서가 계약 전부터 가진 권리는 그대로 프리랜서에게 남는다.
제8조(재위탁) 프리랜서는 회사의 사전 동의 없이 업무의 전부 또는 일부를 제3자에게 다시 맡기지 않는다.
제9조(계약의 해지) 어느 한쪽이 이 계약을 위반하고 상당한 기간을 정한 시정 요구에도 고치지 않으면 상대방은 서면으로 계약을 해지할 수 있다. 해지 때까지 수행한 업무의 보수는 수행한 정도에 따라 정산한다.
제10조(손해배상) 어느 한쪽이 고의 또는 과실로 이 계약을 위반하여 상대방에게 손해를 끼친 경우 그 손해를 배상한다.
제11조(분쟁 해결) 이 계약에 관한 분쟁은 양쪽이 협의하여 해결하고, 협의가 되지 않으면 회사 소재지 관할 법원에서 해결한다.
제12조(기타) 이 계약에 정함이 없는 사항은 관계 법령과 일반 상관례에 따른다. 계약 내용의 변경은 양쪽이 합의하여 새 계약으로 한다."""
YEAR_DIV_MAX = 24


def year_plan_text(pay: dict) -> list:
    """년급 분할 지급 문구(회사가 계약서에 적은 값으로만). 년급이 아니면 []."""
    if pay.get("basis") != "year" or not isinstance(pay.get("amount"), int):
        return []
    div = int(pay.get("divisor") or 12)
    unit = pay["amount"] // div
    out = [f"년급 {pay['amount']:,}원을 {div}회로 나누어 매월 1회분(약 {unit:,}원)을 지급"]
    if div > 12:
        plan = ", ".join(f"{x['month']}월 {x['parts']}회분" for x in pay.get("plan") or [])
        out.append(f"12회를 넘는 {div - 12}회분은 {plan or '(지급 월 미정)'}에 추가 지급" + (f" — {pay['note']}" if pay.get("note") else ""))
    return out


def labor_doc(f: dict) -> dict:
    """근로계약서 → 인쇄·상세용 항목(표준 양식 순서). 값이 비면 빈칸."""
    p, h, pay = f.get("period") or {}, f.get("hours") or {}, f.get("pay") or {}
    days = f.get("work_days") or []
    bonus, extra = f.get("bonus") or {}, f.get("extra") or {}
    cyc = PAY_CYCLE.get((f.get("payday") or {}).get("cycle"), "매월")
    period = (f"{p.get('start') or '    년  월  일'}부터 (근로개시일)" if p.get("open_end")
              else f"{p.get('start') or '    년  월  일'}부터 {p.get('end') or '    년  월  일'}까지")
    amt = pay.get("amount")
    items = [
        (MOEL_HEADINGS[0], [period, MOEL_PERIOD_NOTE]),
        (MOEL_HEADINGS[1], [f.get("place") or ""]),
        (MOEL_HEADINGS[2], [f.get("job") or ""]),
        (MOEL_HEADINGS[3], [f"{h.get('start') or '  :  '}부터 {h.get('end') or '  :  '}까지 (휴게시간 : {h.get('brk_from') or '  :  '}~{h.get('brk_to') or '  :  '})"]),
        (MOEL_HEADINGS[4], [f"매주 {len(days)}일({', '.join(DOW_NAME[d] for d in days) or '요일 미정'}) 근무, 주휴일 매주 {DOW_NAME[f['weekly_off']] if isinstance(f.get('weekly_off'), int) else '  '}요일"]),
        (MOEL_HEADINGS[5], [
            f"{LABOR_BASES.get(pay.get('basis'), '월(일, 시간)급')} : {amt:,}원" if isinstance(amt, int) else f"{LABOR_BASES.get(pay.get('basis'), '월(일, 시간)급')} : ________원",
            *[f"  · {x}" for x in year_plan_text(pay)],
            f"상여금 : 있음 ({'○' if bonus.get('on') else ' '}) {bonus.get('amount') or 0:,}원, 없음 ({' ' if bonus.get('on') else '○'})",
            f"기타급여(제수당 등) : 있음 ({'○' if extra.get('on') else ' '}), 없음 ({' ' if extra.get('on') else '○'})"
            + "".join(f"\n  · {x.get('name') or ''} {int(x.get('amount') or 0):,}원" for x in (extra.get("items") or []) if extra.get("on")),
            f"임금지급일 : {cyc}({'매주 또는 매일' if cyc == '매월' else ''}) {(f.get('payday') or {}).get('day') or '  '}일(휴일의 경우는 전일 지급)".replace("()", ""),
            "지급방법 : " + ", ".join(f"{n}({'○' if f.get('pay_method') == k else ' '})" for k, n in PAY_METHOD.items()),
        ]),
        (MOEL_HEADINGS[6], [MOEL_LEAVE]),
        (MOEL_HEADINGS[7], ["  ".join(f"{'☑' if (f.get('insurance') or {}).get(k) else '□'} {n}" for k, n in INSURANCE)]),
        (MOEL_HEADINGS[8], [MOEL_ISSUE]),
        (MOEL_HEADINGS[9], [MOEL_DUTY]),
        (MOEL_HEADINGS[10], [MOEL_ETC]),
    ]
    e, w = f.get("employer") or {}, f.get("worker") or {}
    return {"title": "표준근로계약서" + ("" if p.get("open_end") else " (기간의 정함이 있는 경우)"),
            "preamble": MOEL_PREAMBLE.format(employer=e.get("name") or "________", worker=w.get("name") or "________"),
            "items": [{"h": h_, "lines": ls} for h_, ls in items], "date": f.get("written") or "",
            "employer": [["사업체명", e.get("name") or ""], ["전화", e.get("phone") or ""], ["주소", e.get("addr") or ""], ["대표자", e.get("ceo") or ""]],
            "worker": [["주소", w.get("addr") or ""], ["연락처", w.get("phone") or ""], ["성명", w.get("name") or ""]], "source": MOEL_SOURCE}


def free_doc(f: dict) -> dict:
    """프리랜서 계약서 → 항목(입력한 값만, 근로계약서 양식 문구는 쓰지 않음)."""
    e, w, p, pay = f.get("employer") or {}, f.get("party") or {}, f.get("period") or {}, f.get("pay") or {}
    terms, dl, wh = f.get("terms") or {}, f.get("deliver") or {}, f.get("withhold") or {}
    amt = pay.get("amount")
    items = [
        ("당사자", [f"회사: {e.get('name') or ''} · 대표자 {e.get('ceo') or ''} · {e.get('addr') or ''}",
                 f"프리랜서: {w.get('name') or ''} · 연락처 {w.get('phone') or ''} · {w.get('addr') or ''}"]),
        ("업무 범위(과업 내용)", [f.get("scope") or ""]),
        ("계약 기간", [f"{p.get('start') or ''} ~ {p.get('end') or ''}"]),
        ("수행 장소·방식", [" · ".join(x for x in ((f.get("place") or {}).get("mode") or "", (f.get("place") or {}).get("where") or "") if x)]),
        ("보수", [f"{FREE_BASES.get(pay.get('basis'), '')} {amt:,}원" if isinstance(amt, int) else FREE_BASES.get(pay.get("basis"), "")]),
        ("지급 조건", [f"지급 시기: {terms.get('when') or ''}", f"지급 방법: {terms.get('method') or ''}", f"검수 뒤 지급: {'예' if terms.get('after_check') else '아니오'}"]),
        ("결과물(산출물)과 제출 방법", [dl.get("items") or "", f"제출 방법: {dl.get('how') or ''}"]),
        ("원천징수", [f"사업소득 원천징수 대상: {'예' if wh.get('target') else '아니오'}" + (f" · 메모 {wh.get('memo')}" if wh.get("memo") else ""), WITHHOLD_NOTE]),
        ("기타 특약", [f.get("special") or ""]),
    ]
    if f.get("clauses"):
        items.append(("계약 조항", [f["clauses"]]))
    return {"title": "프리랜서 계약서", "preamble": "", "items": [{"h": h_, "lines": ls} for h_, ls in items], "date": f.get("written") or "",
            "employer": [["사업체명", e.get("name") or ""], ["대표자", e.get("ceo") or ""], ["주소", e.get("addr") or ""]],
            "worker": [["성명 또는 상호", w.get("name") or ""], ["연락처", w.get("phone") or ""], ["주소", w.get("addr") or ""]], "source": ""}
