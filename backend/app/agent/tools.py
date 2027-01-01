"""Claude 에 노출하는 도구. 시스템 질문 처리는 읽기(lookup_*)와 제안(propose_*)뿐이다.
실행은 사용자가 화면의 [실행]·[입력]을 누르거나 채팅으로 "네"·"입력"이라고 확인해야 하며 사용자 본인의 권한으로 기존 API 를 통해 이루어진다. 쓰기 도구는 노출하지 않는다.
일반 질문(시스템 밖)은 웹 검색 도구만 쓰는 별도 호출로 처리한다(회사 데이터에 접근하는 도구 없음).
구현 시점: Phase 6
"""
PROPOSABLE = ("/출근", "/퇴근", "/직출근", "/직퇴근", "/외근", "/퇴근정정", "/연차", "/오전반차", "/오후반차", "/보상휴가", "/연장", "/자동출퇴근")
NO_ARGS = ("/출근", "/퇴근", "/직출근", "/직퇴근", "/외근", "/퇴근정정")

TOOLS = [{
    "name": "propose_command",
    "description": "사용자의 요청을 실행 가능한 명령 하나로 제안한다. 실제로 실행되지는 않으며 사용자가 [실행]을 눌러야 한다. "
                   "요청이 분명할 때만 호출하고, 정보가 부족하면 호출하지 말고 되물어라.",
    "input_schema": {
        "type": "object",
        "properties": {
            "command": {"type": "string", "enum": list(PROPOSABLE), "description": "제안할 명령"},
            "args": {"type": "string", "description": "명령 인자. /연차·/오전반차·/오후반차: '날짜 [보상]' (날짜는 YYYY-MM-DD, M/D, 오늘, 내일, 모레). "
                                                      "여러 날은 /연차 '시작 [오후] ~ 끝 [오전] [보상]'(예: 2026-12-23 오후 ~ 2026-12-26 오전 = 첫날 오후반차, 사이 종일, 끝날 오전반차). "
                                                      "/보상휴가: '날짜 N시간 [늦게출근|일찍퇴근]' 30분 단위 시간 사용(예: 2026-12-02 1.5시간 늦게출근, 기본 일찍퇴근). "
                                                      "/연장: '[날짜] 시간 [사유 내용]' 또는 '[날짜] HH:MM~HH:MM [사유 내용]'(예: 2026-12-02 2, 2026-12-02 1시간 30분 사유 배포 작업). 사유를 말했으면 반드시 넣는다. "
                                                      "/자동출퇴근: 공백으로 구분한 설정 토큰(켜기 끄기 알림만 자동기록 알림켜기 알림끄기 거래처허용 거래처제외 기본값, "
                                                      "출근=시작~끝/간격, 퇴근=시작~끝/간격 — 시작·끝은 HH:MM 시각 또는 기준 시각 앞뒤 분 -30·0·+30, 간격은 5~30분, "
                                                      "끝·간격은 생략 가능. 관리자의 회사 기본값은 맨 앞에 '회사'). 설정 보기는 빈 문자열. 나머지 명령은 빈 문자열."},
            "summary": {"type": "string", "description": "사용자에게 보여 줄 한 줄 요약(예: '12월 24일 연차 1일 신청')"},
        },
        "required": ["command", "summary"],
    },
}]

# v4.76 근태 질의응답: 모델이 문맥을 보고 '내 정보'를 조회한다(읽기 전용, 본인 것만). 결과로 답을 만든다.
LOOKUP_TOOL = {
    "name": "lookup_my_info",
    "description": "근태 탭 정보를 조회한다(읽기 전용). 기본은 사용자 본인, person 에 이름을 주면 그 직원(권한은 서버가 판정). 질문에 답하는 데 [현재 정보]에 없는 데이터가 필요할 때만 호출한다. "
                   "topic: punches(출퇴근·외근 기록과 장소), week(주간 근무시간·초과·지각·조퇴, 일별 출퇴근), leave(연차·보상휴가 잔여와 휴가 신청 내역), "
                   "ot(연장근무 신청 내역), schedule(일정·캘린더), todo(투두·할 일, 기간 무관), expense(경비 내역). "
                   "from·to 는 YYYY-MM-DD(하루면 같은 날짜, 최대 1년 — 지난달·다음 달도 가능). 결과에 없는 내용은 지어내지 말 것. "
                   "error 가 오면 그 문장을 그대로 짧게 안내할 것.",
    "input_schema": {
        "type": "object",
        "properties": {
            "topic": {"type": "string", "enum": ["punches", "week", "leave", "ot", "schedule", "todo", "expense"]},
            "from": {"type": "string", "description": "시작일 YYYY-MM-DD"},
            "to": {"type": "string", "description": "끝일 YYYY-MM-DD"},
            "person": {"type": "string", "description": "다른 직원을 물을 때만 그 이름(예: 홍길동). 본인이면 비움"},
        },
        "required": ["topic"],
    },
}
# v4.96 일정·투두 등록: 대화에서 알아낸 항목만 넣는다(모르는 항목은 비움). 서버가 검사해 빠진 항목(missing)이나 오류(error)를 돌려주면
# 그것을 사용자에게 한두 개씩 묻고, 다 갖춰지면 화면에 등록 양식 카드가 뜬다. 저장은 사용자가 카드의 [입력]을 눌러야 된다.
ENTRY_TOOL = {
    "name": "propose_entry",
    "description": "일정(캘린더) 또는 투두(할 일)를 등록하려는 요청에서 지금까지 대화로 알게 된 항목을 넘긴다. 저장하지 않는다. "
                   "모르는 항목은 비워 두고 추측하지 말 것(제목은 요청 내용으로 짧게 지어도 됨). 사용자가 앞서 말한 값과 이번 답을 합쳐서 매번 전체를 다시 넘긴다. "
                   "결과의 missing·error 를 보고 되묻고, ok 면 카드가 뜬 것이다.",
    "input_schema": {
        "type": "object",
        "properties": {
            "type": {"type": "string", "enum": ["schedule", "todo"]},
            "title": {"type": "string", "description": "제목(짧게)"},
            "date": {"type": "string", "description": "일정 시작일 또는 투두 날짜. YYYY-MM-DD(날짜표 참고)"},
            "end_date": {"type": "string", "description": "일정이 여러 날이면 마지막 날 YYYY-MM-DD"},
            "start_time": {"type": "string", "description": "일정 시작 HH:MM(정시·30분). 종일이면 비움"},
            "end_time": {"type": "string", "description": "일정 끝 HH:MM. 말하지 않았으면 비움(서버가 1시간으로)"},
            "all_day": {"type": "boolean", "description": "종일 일정"},
            "scope": {"type": "string", "enum": ["내부", "외부"], "description": "일정 구분"},
            "event_kind": {"type": "string", "enum": ["사내미팅", "거래처 미팅", "원격점검", "일반 미팅", "방문점검", "상주근무", "일반", "휴가", "기타"],
                           "description": "일정 종류. 내부: 사내미팅·거래처 미팅·원격점검·일반·휴가·기타 / 외부: 일반 미팅·거래처 미팅·방문점검·일반·기타·상주근무"},
            "client": {"type": "string", "description": "거래처(거래처 미팅·방문점검·원격점검·상주근무는 필수)"},
            "room": {"type": "string", "description": "회의실: 10층 베란다·라라·그린룸·에어·탈건·휴게실, 11층 1호기·2호기, 세라젬룸"},
            "people": {"type": "string", "description": "함께할 사람·팀"},
            "vis": {"type": "string", "enum": ["전사", "내본부", "특정인", "개인(비공개)"], "description": "공개 범위(말 없으면 비움=전사)"},
            "who": {"type": "string", "description": "공개 범위가 특정인일 때 대상"},
            "detail": {"type": "string", "description": "상세 내용"},
            "due": {"type": "string", "description": "투두 기한 YYYY-MM-DD(없으면 비움=당일)"},
            "assignee": {"type": "string", "description": "투두를 다른 사람에게 지시·요청할 때 그 이름(본인 할 일이면 비움)"},
            "wbs_hours": {"type": "number", "description": "투두의 표준 업무 시간(시간) 추정. 처음 한 번만 정하고 이후 바꾸지 않음"},
            "repeat": {"type": "string", "enum": ["", "daily", "weekly"], "description": "반복 일정: daily(평일 매일) · weekly(매주). 반복이 아니면 비움"},
            "repeat_weekdays": {"type": "string", "description": "weekly 의 요일(예: '월' 또는 '월,수'). 비우면 시작일의 요일"},
            "repeat_until": {"type": "string", "description": "반복 끝 날짜 YYYY-MM-DD. 사용자가 말하지 않았으면 비움(서버가 되묻게 함)"},
        },
        "required": ["type"],
    },
}
# v5.0 재고·PJT 읽기 도구(API 우선): 화면 규칙이 놓친 말투도 모델이 서버 결과로 답한다. 쓰기는 없다.
STOCK_TOOL = {
    "name": "lookup_stock",
    "description": "회사 재고(서버 원장)를 조회한다(읽기 전용). q 를 비우면 전체 품목 수량·안전재고 미달, q 에 품목 이름이나 바코드를 주면 그 품목. "
                   "결과의 수량만 답하고 지어내지 말 것. 입고·불출·품목 등록은 저장하지 않는다(재고 버튼의 [입고]·[불출]·[등록] 안내).",
    "input_schema": {"type": "object", "properties": {"q": {"type": "string", "description": "품목 이름 또는 바코드. 전체면 비움"}}},
}
PJT_TOOL = {
    "name": "lookup_pjt",
    "description": "사용자가 볼 수 있는 PJT(프로젝트) 현황을 조회한다(읽기 전용): 진행/완료, 단계, 내 역할, 예산 소진율, 내 할일·지연 할일, 내 승인 대기 건수. "
                   "q 에 프로젝트 이름·코드·거래처 일부나 결재 문서번호(예: BR-2026-0401)를 주면 그 프로젝트만 찾고, 수행 창과 같은 상세를 준다: "
                   "단계 목록(phases), 투입 인력(이름·역할·투입율·M/M·인건비), 발주 건수·상태, 할일, 그 프로젝트의 결재 문서(docs), 예산 항목별 배정·사용·잔여, "
                   "총비용·실제 집행 비용(cost). 결과에 없는 숫자는 지어내지 말 것.",
    "input_schema": {"type": "object", "properties": {"q": {"type": "string", "description": "프로젝트 이름·코드·거래처 일부 또는 결재 문서번호. 전체면 비움"}}},
}
# v5.7b 프로젝트 대화 스레드(읽기 전용). 할 일(칸반)과 다르다.
PJT_THREAD_TOOL = {
    "name": "lookup_pjt_thread",
    "description": "PJT수행 대화방의 스레드를 조회한다(읽기 전용). 스레드 = '# 전체'와 서브 스레드(예: # 발주파트), 그리고 글에 달린 답글 스레드. 할 일과 다르다. "
                   "thread 를 비우면 스레드 목록(이름·주제·보관 여부·만든 사람·글 수·마지막 글 시각·내가 쓴 적 있는지), "
                   "thread 를 주면 그 스레드의 최근 글(작성자·시각·내용, 답글은 원글 아래)과 그 스레드에 연결된 할 일. "
                   "mine=true 면 내가 쓰거나 답글을 단 답글 스레드. 결과에 없는 글은 지어내지 말 것.",
    "input_schema": {"type": "object", "properties": {
        "q": {"type": "string", "description": "프로젝트 이름·코드·결재 문서번호. 비우면 진행 중인 내 프로젝트"},
        "thread": {"type": "string", "description": "스레드 이름(예: 발주파트, 전체). 목록이면 비움"},
        "mine": {"type": "boolean", "description": "내가 참여한 답글 스레드만"},
        "n": {"type": "integer", "description": "최근 글 개수(기본 10, 최대 30)"}}},
}
# 본인 대시보드(모달): 주제·기간만 고르면 숫자는 서버가 계산한다(my_dash.TOOL 과 같은 이름·형식)
from app.services.my_dash import TOOL as DASH_TOOL  # noqa: E402

# v5.3 확인 카드: 완료·삭제·취소·확정·기록은 서버가 대상만 찾아 카드로 보여 주고, 사용자가 [실행]·'네'로 확인해야 처리된다.
ACTION_TOOL = {
    "name": "propose_action",
    "description": "확인이 필요한 업무를 확인 카드로 보여 준다(처리하지 않는다: 사용자가 카드의 [실행]을 누르거나 '네'라고 답해야 처리된다). "
                   "투두 완료·완료 되돌리기·삭제·수정(제목·기한), 내 저장된 일정 삭제·수정(시각·제목·회의실·함께할 사람), 휴가·연장 신청 취소, 경비 결재(그달 체크된 경비 확정), "
                   "업무 기록·일일 업무보고 새로 쓰기, 저장된 업무 기록·일보 조회(worklog_view: 결과를 그대로 전함)·수정·삭제, "
                   "내 차례 결재 문서 승인·반려, 재고 입고·불출(품목·수량), PJT 등록·할 일·발주(pjt_screen: 화면 안내만), "
                   "PJT 대화 스레드에 글 올리기(pjt_post: query=프로젝트, thread=스레드 이름, text=올릴 글 — 사용자가 내용을 분명히 말했을 때만). "
                   "내 계약서 확인·내용 질문(contract_ack: 짧은 요약 + [내용 확인] 카드). "
                   "요청이 둘이면 종류마다 한 번씩 부른다. 대상이 여러 개면 카드에서 고른다.",
    "input_schema": {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["todo_done", "todo_undone", "todo_delete", "todo_edit", "event_delete", "event_edit",
                                                "leave_cancel", "ot_cancel", "expense_close", "worklog", "daily_report",
                                                "worklog_view", "worklog_edit", "worklog_delete", "approval_ok", "approval_reject",
                                                "stock_in", "stock_out", "pjt_screen", "pjt_post", "expense_delete", "expense_edit",
                                                "todo_view", "leave_view", "ot_view", "expense_status", "approval_view", "event_deleted_view", "contract_ack"]},
            "query": {"type": "string", "description": "대상 제목·품목 이름의 단어(예: 회의록, A4 용지). 모르면 비움"},
            "date": {"type": "string", "description": "대상 날짜 YYYY-MM-DD(하루). 업무 기록·보고는 그 날짜(없으면 오늘). 투두 수정이면 새 기한"},
            "from": {"type": "string", "description": "기간 시작 YYYY-MM-DD"},
            "to": {"type": "string", "description": "기간 끝 YYYY-MM-DD"},
            "month": {"type": "string", "description": "경비 확정 월 YYYY-MM"},
            "time": {"type": "string", "description": "일정 수정: 새 시작 시각 HH:MM"},
            "title": {"type": "string", "description": "일정 수정: 새 제목"},
            "room": {"type": "string", "description": "일정 수정: 새 회의실(예: 그린룸, 11층 1호기)"},
            "people": {"type": "string", "description": "일정 수정: 함께할 사람에 더할 이름(쉼표로 여럿)"},
            "qty": {"type": "integer", "description": "재고 입고·불출 수량"},
            "thread": {"type": "string", "description": "pjt_post: 글을 올릴 스레드 이름(없으면 '# 전체')"},
            "text": {"type": "string", "description": "업무 기록에 사용자가 말한 내용(그대로) · 투두 수정의 새 제목 · 업무 기록 수정의 새 내용 · 스레드에 올릴 글"},
        },
        "required": ["kind"],
    },
}
SYSTEM_TOOLS = TOOLS + [LOOKUP_TOOL, ENTRY_TOOL, STOCK_TOOL, PJT_TOOL, PJT_THREAD_TOOL, DASH_TOOL, ACTION_TOOL]
READ_TOOLS = ("lookup_my_info", "propose_entry", "lookup_stock", "lookup_pjt", "lookup_pjt_thread", "make_dashboard", "propose_action")   # 결과를 모델에 돌려주고 한 번 더 도는 도구

# 일반 질문 전용: Anthropic 서버 측 웹 검색(질문당 최대 4회). 회사 데이터에는 접근하지 않는다.
# user_location: 날씨·교통처럼 지역이 필요한 검색이 미국 기준으로 나오지 않게 한국(국가·시간대만, 좌표 없음)
USER_LOCATION = {"type": "approximate", "country": "KR", "timezone": "Asia/Seoul"}
# max_uses 1(v4.55, 이전 2) · search_context_size low: 검색 결과 본문이 입력 토큰의 대부분이라 줄인다(v4.45). OpenAI 어댑터는 search_context_size 를 쓴다.
WEB_TOOL = {"type": "web_search_20250305", "name": "web_search", "max_uses": 1, "user_location": USER_LOCATION, "search_context_size": "low"}
# 깊은 검색: 사용자가 [구글 검색을 해드릴까요?]를 누르거나 "자세히 검색해줘"처럼 직접 요청할 때만(예전 수준: 4회, 본문 보통)
WEB_TOOL_DEEP = {**WEB_TOOL, "max_uses": 4, "search_context_size": "medium"}

# 내부 데이터 분석 도구(읽기 전용). 결과는 서버가 집계값만 돌려준다(개인 이름·원본 기록 없음).
ANALYSIS_METRICS = ["work_hours", "ot_hours", "present_days", "leave_days", "late_min"]
ANALYZE_TOOL = {
    "name": "analyze_data",
    "description": "워크 허브 근태 데이터를 집계·통계 분석한다(읽기 전용). op: describe(요약 통계: 합계·평균·중앙값·최소·최대·사분위·4분위범위·분산·표준편차·자유도), "
                   "correlate(두 지표의 피어슨 상관계수), diff(두 기간 평균 차이). 기간은 YYYY-MM-DD. group_by: week(주 단위 전체) 또는 org(조직별, 최소 5명 이상 조직만). "
                   "지표: work_hours(주간 실근무 시간), ot_hours(주간 초과근무 시간), present_days(출근일 수), leave_days(휴가 일수), late_min(지각 분). "
                   "sales(매출)는 아직 데이터가 없다. 결과 숫자만 사용하라.",
    "input_schema": {
        "type": "object",
        "properties": {
            "op": {"type": "string", "enum": ["describe", "correlate", "diff"]},
            "metric": {"type": "string", "enum": ANALYSIS_METRICS + ["sales"]},
            "metric_y": {"type": "string", "enum": ANALYSIS_METRICS, "description": "correlate 일 때 두 번째 지표"},
            "group_by": {"type": "string", "enum": ["week", "org"]},
            "from": {"type": "string", "description": "시작일 YYYY-MM-DD"},
            "to": {"type": "string", "description": "끝일 YYYY-MM-DD"},
            "from_b": {"type": "string", "description": "diff 비교 기간 시작"},
            "to_b": {"type": "string", "description": "diff 비교 기간 끝"},
        },
        "required": ["op", "metric", "from", "to"],
    },
}
