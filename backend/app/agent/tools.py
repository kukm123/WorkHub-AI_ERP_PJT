"""Claude 에 노출하는 도구. 시스템 질문 처리에는 '명령 제안' 하나뿐이다(읽기·제안 전용).
실행은 사용자가 화면에서 [실행]을 눌러야 하며 사용자 본인의 권한으로 기존 API 를 통해 이루어진다. 쓰기 도구는 노출하지 않는다.
일반 질문(시스템 밖)은 웹 검색 도구만 쓰는 별도 호출로 처리한다(회사 데이터에 접근하는 도구 없음).
구현 시점: Phase 6
"""
PROPOSABLE = ("/출근", "/퇴근", "/직출근", "/직퇴근", "/외근", "/퇴근정정", "/연차", "/오전반차", "/오후반차", "/연장", "/자동출퇴근")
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
                                                      "/연장: '[날짜] 시간' 또는 '[날짜] HH:MM~HH:MM'(예: 2026-12-02 2). "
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
SYSTEM_TOOLS = TOOLS + [LOOKUP_TOOL]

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
