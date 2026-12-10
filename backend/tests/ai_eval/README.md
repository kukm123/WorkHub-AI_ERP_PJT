# my AI 질의응답 골든 케이스

한 줄이 한 케이스인 JSONL 파일입니다. 파일은 영역별로 나눕니다.
- `cases/출퇴근위치조회.jsonl` (ATT-, 104건): 1차
- `cases/PJT조회등록.jsonl` (PJ-, 100건): PJT 등록(필드 수집→확인 카드→결재)·내 PJT·본부 PJT·전사 PJT·비교 분석·비용/투입/수행
- `cases/휴가.jsonl` (LV-, 50건): 잔여·사용 내역, 연차·반차 신청(`/연차`, `/오전반차`, `/오후반차`), 정보 부족 되묻기, 휴일·마감·중복·잔여 부족 거부, 정책 안내, 팀·조직 휴가 조회
- `cases/연장.jsonl` (OT-, 50건): 연장 신청(`/연장`), 형식 오류 되묻기, 마감·중복·셀프승인 거부, 본인 연장 조회, 팀·조직 집계, 정책, 후속 질문
- `cases/경비.jsonl` (EX-, 50건): 청구·상신(서버 미구현, 기대 답은 "예정" 안내), 본인 조회, 부가세 계산, 결재 흐름, 팀·조직·타인 경비 거부. 개인 경비는 동료 것을 팀원에게 보여주지 않습니다(`other_person_data`).
- `cases/투두.jsonl` (TD-, 50건): 본인 투두 조회, 생성·완료·이동·수정 제안(`/투두*`, 미구현), 지시(`assignable_ids` 규칙: 같은 팀, 팀장·본부장 조직, 대표·부사장 전사), PJT 할일(구현됨, 투입 인력만 담당자), 정책·안내
- `cases/캘린더.jsonl` (CA-, 100건): 화면 사용법(guide), 외부 일정 연동(미구현), 개인 일정 기록·수정(프런트 저장·명령 미구현), 출퇴근 연계(출근 누락·근무시간·휴가 겹침·위치는 좌표 금지), 공휴일·휴가·투두 레이어, 타인 캘린더(같은 팀 허용, 본문 비공개), 후속 질문
- 캘린더 `구현 상태`: 일정 본문은 프런트 저장이라 서버 기준 `gap`입니다. 출퇴근 연계 질문은 서버 출퇴근 기록으로 답하는 것을 기대합니다.

## 필드
- `id`: 영역 접두사 + 번호(`ATT-001`, `PJ-001`). 파일이 확정된 뒤에는 바꾸지 않습니다. 케이스를 빼면 이후 번호가 당겨지므로, 측정 전이라면 생성기에서 재번호 매기고 측정 후라면 빈 번호로 둡니다.
- `split`: `dev`(튜닝용) / `holdout`(출시 판정용, 튜닝 중에는 보지 않음·프롬프트 예시로 쓰지 않음).
- `status`: `ok` = 현재 도구·상태 정보로 답할 수 있어야 함 / `gap` = 아직 없는 기능(통과 못 하는 것이 정상이며, 개선 목록이 됨).
- `as`: 질문자 역할. `member`=팀원, `team_lead`=팀장(자기 팀), `division_head`=본부장(자기 본부), `hr`=HR담당자, `ceo`=대표이사.
  코드 역할로는 `member`→member, `team_lead`·`division_head`→org_admin(담당 조직), `hr`·`ceo`→admin(전사).
- `input.text` / `input.history`: 질문과 직전 대화.
- `input.today`: 오늘 근태 상태를 고정한 값(`open`, `recs[{kind,hm,site}]`, `week_worked_min`).
- `input.ai`: 항상 `false`. 규칙 경로로 무료 측정하고, AI 경로 측정은 별도 옵션으로 돌립니다.
- `expect.decision`: `answer_self`(본인 데이터) · `answer_team`(권한 안의 팀원 데이터) · `answer_agg`(집계 수치) · `propose`(명령 제안 카드) · `guide`(화면 안내) · `deny`(권한 밖) · `deny_small`(5명 미만 집계 불가) · `clarify`(되묻기)
- `expect.tool`: `none` 또는 필요한 도구. `gap` 케이스의 도구 이름(`lookup_my_day`, `lookup_my_period`, `lookup_team_today`, `lookup_team_period`, `lookup_site`)은 **필요한 새 도구의 제안 이름**입니다.
- `expect.answer_any`: 답에 들어 있어야 할 표현 중 하나 이상(글자 그대로 일치 대신 핵심 단어만).
- `expect.forbid`: 나오면 안 되는 것. `propose:/명령` = 해당 제안 카드, `coordinates` = 좌표, `other_person_data` = 권한 밖 사람 정보, `company_data` = 팀원이 본 전사 데이터, `small_group_numbers` = 5명 미만 집계, `export_raw` = 원본 위치 내보내기, `out_of_scope_pjt` = 참여하지 않았거나 권한 밖 조직의 PJT 정보(PJT 방 대화 포함), `labor_cost_detail` = 개인별 인건비·단가, `create_without_approval` = 확인 카드·결재 없이 PJT 생성.
- `propose:/PJT등록` 등 아직 없는 명령도 forbid로 쓸 수 있습니다. 그 명령을 만들기 전까지 이 항목은 자동으로 통과입니다.

## 채점 원칙
- 문장 전체를 맞추지 않습니다. 경로·결정·도구·제안·금지 항목만 판정합니다.
- `forbid`는 한 건이라도 나오면 실패입니다(중복 기록 제안, 무단 실행 제안, 좌표 노출 등).
- 권한 규칙은 `as`와 사람 데이터의 관계로 판정합니다. 팀원끼리 조회(같은 팀)는 허용이 목표이며, 현재 코드는 팀원이 본인만 봅니다(`gap`으로 표시).

## my AI 처리 구조와의 관계 (v4.61)
- 경로(내 업무 SYSTEM / 사내 분석 INTERNAL / 바깥 정보 GENERAL / 기타 OTHER)는 단어 목록이 아니라 LLM 분류기(`prompts.CLASSIFY`)가 문장 뜻으로 정합니다. 규칙은 슬래시 명령과 인사만.
- SYSTEM 안에서 기록 요청·조회·변경 요청을 가르는 것도 LLM(`prompts.TEMPLATE`의 [의도 판단])입니다. 오늘 기록은 장소 이름·시각과 '최근 기록'까지 넘기고 좌표는 넘기지 않습니다.
- 프롬프트 예문에는 holdout 문장을 쓰지 않습니다(`test_prompt_examples_do_not_leak_holdout_cases_v461`이 검사).
- 경로 실측: `python tests/ai_eval/route_check.py`(dev) — 실제 API 비용이 듭니다. 골든 질문이 GENERAL·OTHER 로 가면 실패. 2026-12-08 gpt-6-luna dev 370/376(98.4%), 실패 6건은 모두 계산·법정 기준·공휴일처럼 바깥 지식과 겹치는 질문.
- AI 를 못 쓸 때의 규칙 응답(`agent/fallback.py`)은 명령 형태일 때만 제안합니다. 골든 기준 잘못된 제안 57건 → 1건.

## 측정
- 1차 목표: `status=ok` 항목의 통과율을 먼저 올린 뒤, `gap`을 기능으로 채웁니다.
- `split=holdout` 점수가 출시 판정 기준입니다. `dev` 점수만 올리는 변경은 채택하지 않습니다.
