/**
 * 슬래시 명령 해석 후 서버 호출. 근태(출근·퇴근·직출·직퇴·외근)·휴가·연장근무는 실제 API 를 쓰고,
 * v5.3 /업무 /일보 는 서버가 만든 초안 확인 카드([저장]을 눌러야 저장)를 보여 준다.
 * 자연어 해석은 Phase 6(Claude Haiku 5.5)에서 추가한다. 지금은 '출근'·'퇴근' 단어만 명령으로 인식한다.
 * 구현 시점: Phase 2~3
 */
import { get, post, streamPost } from '../core/api.js';
import { nowIso } from '../core/clock.js';
import { addDays, dayOf, hm, mdy } from '../core/dates.js';
import * as punch from './punch.js';
import * as auto from './auto.js';
import { unwrap, CMDS, PLANNED_NOTE } from './cmddefs.js';
import * as M from './messages.js';
import * as expense from './expense.js';
import * as pjt from './pjt.js';
import * as stock from './stock.js';
import * as dash from './dash.js';
import * as EN from './entry.js';
import * as ACT from './actions.js';
import { play as playExamples } from './demo.js';
import { snapshot as localInfo } from './localInfo.js';

const KIND_OF = { '/출근': 'in', '/퇴근': 'out', '/직출근': 'dirIn', '/직퇴근': 'dirOut', '/외근': 'field' };
const today = () => dayOf(nowIso());

/** 'YYYY-MM-DD' · 'M/D' · 오늘/내일/모레/어제/그저께 → 날짜. 못 읽으면 null.
 *  연도 없는 날짜는 최근 31일 안에 지난 날이면 지난 그 날, 그보다 오래됐으면 다음 해(서버 near_date 와 같은 규칙). */
const NEAR_BACK = 31;
export function parseDate(tok, base = today()) {
  if (!tok) return null;
  if (tok === '오늘') return base;
  if (tok === '내일') return addDays(base, 1);
  if (tok === '모레') return addDays(base, 2);
  if (tok === '어제') return addDays(base, -1);
  if (tok === '그저께' || tok === '그제') return addDays(base, -2);
  let m = tok.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = tok.match(/^(\d{1,2})[/.](\d{1,2})$/) || tok.match(/^(\d{1,2})월\s*(\d{1,2})일?$/);
  if (m) {
    const tail = `-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, y = +base.slice(0, 4), from = addDays(base, -NEAR_BACK);
    return [y - 1, y, y + 1].map(n => n + tail).find(d => d >= from);
  }
  return null;
}

/** 퀵버튼 [사용 방법 예시]에서 고른 한 가지. 명령 목록은 /도움말. */
export const examples = id => playExamples(id);

export const greet = () => M.bot("안녕하세요, my AI입니다. 문장을 입력하면 AI가 먼저 무슨 뜻인지 이해해서 내부 시스템(출퇴근·휴가·연장근무) 처리, 외부 검색(시세·뉴스·오류 분석 등), 기타 대화로 나누어 도와드립니다. 예: 퇴근할게요 · 다음주 월요일 연차 쓰고 싶어 · 삼성전자 주가는? · 서버 connect() failed 111 원인이 뭐야. 근태 명령은 [실행]이나 위치 확인(예/아니오)을 거쳐 처리되고, /명령어도 그대로 쓸 수 있어요. 전체 목록은 /도움말")
/** v4.83 그날 첫 화면: 오늘 안내 카드(휴가·일정·투두·진행 중 PJT). 서버에서 못 받으면 예전 인사말. */
export async function greetToday() {
  try {
    const b = await get('/me/briefing');
    if (!M.todayList().length) M.card({ type: 'brief', data: b });
  } catch { if (!M.todayList().length) greet(); }
}

const PUNCH_CMDS = ['/출근', '/퇴근', '/직출근', '/직퇴근', '/외근', '/퇴근정정'];
const SIMPLE_WORD = /^(출근|퇴근|직출근|직퇴근|외근)\s*(해줘|할게요?|합니다|등록(해줘)?|기록(해줘)?)?[.!]?$/;

/** AI 답 글에 나온 인자 없는 명령(예: "/외근 명령을 제안드리고") → 말풍선의 [실행] 버튼. 긴 이름부터 찾는다(/퇴근정정 ≠ /퇴근). */
const QUICK_RE = /\/(퇴근정정|자동출퇴근|직출근|직퇴근|출근|퇴근|외근)/g;
export const quickCmds = text => {
  const all = [...new Set([...String(text || '').matchAll(QUICK_RE)].map(x => '/' + x[1]))];
  return all.length > 2 ? [] : all;            // 셋 이상이면 명령 목록 안내이지 권하는 말이 아니다
};
/** "실행"·"네"·"응"·"입력"처럼 직전 답의 버튼·제안·등록 양식을 그대로 하겠다는 짧은 대답 */
const GO_WORD = /^(실행|실행해(줘|요|주세요)?|진행(해줘|해요|해)?|해\s*줘|네|예|응|ㅇㅇ|ㅇ|ㄱ|ㄱㄱ|고|좋아요?|그래|입력|입력해(줘|요|주세요)?|저장(해|해줘|해요|해주세요)?|등록(해|해줘|해요|해주세요)?|신청(해|해줘|해요|해주세요)?|그렇게\s*해(줘|요|주세요)?)[.!~]?$/;
/** "취소"·"아니"처럼 직전 제안·등록 양식을 하지 않겠다는 짧은 대답 */
const NO_WORD = /^(취소|취소해(줘|요|주세요)?|아니(요|야|오)?|아뇨|안\s*해|하지\s*마|됐어|ㄴㄴ|노)[.!~]?$/;
/** 짧은 대답이면 직전 my AI 답에서 실행(또는 취소)할 것 하나를 찾는다: 말풍선 [실행] 버튼(하나일 때), 아직 누르지 않은 제안 카드,
 *  v5.0 아직 입력 전인 일정·투두 등록 양식 카드. 이미 실행·입력·취소한 것은 다시 하지 않는다. */
/** v5.4 아직 열려 있는(확인·취소 전) 카드인가: 제안·등록 양식·확인 카드·출퇴근 확인·경비 확정 목록 */
function isOpen(m) {
  const c = m.kind === 'card' ? m.card : null;
  if (!c || m.demo) return false;
  if (c.type === 'entry') return !c.state || c.state === 'edit';
  if (c.type === 'explist') return !!c.live && !c.confirmed && !c.state;
  return ['proposal', 'action', 'ask', 'consent', 'missout', 'fixout'].includes(c.type) && !c.state;   // v5.4b 동의·퇴근 누락·정정 카드도 '취소' 대상
}
/** 바로 앞 봇 말이 '방금 카드를 닫았다'는 안내인가(연속 '취소'는 그다음 열린 카드로 넘어간다) */
const CANCEL_ACK = /^(진행하지 않았습니다|등록하지 않았습니다|알겠습니다\. 진행하지 않을게요|취소했습니다\.|퇴근 정정을 취소했습니다|\d+월 경비 목록을 닫았습니다)/;
function isCancelAck(m) {
  if (m.kind === 'card') return ['cancel', 'no'].includes(m.card?.state);   // 버튼으로 막 닫은 카드
  return m.kind === 'text' && (m.cancelAck || CANCEL_ACK.test(String(m.text || '').trim()));
}
function targetOf(m, no) {
  const c = m.card;
  if (c.type === 'proposal') return { mid: m.id, proposal: true, cancel: no };
  if (c.type === 'entry') return { mid: m.id, entry: true, editing: c.state === 'edit', cancel: no };
  if (c.type === 'action') return { mid: m.id, action: true, cancel: no };
  if (c.type === 'ask') return { mid: m.id, ask: true, cancel: no };
  if (c.type === 'explist') return no ? { mid: m.id, explist: true } : null;
  if (c.type === 'consent' || c.type === 'missout') return no ? { mid: m.id, punchAsk: true } : null;
  if (c.type === 'fixout') return no ? { mid: m.id, fixout: true } : null;
  return null;
}
export function pendingGo(raw) {
  const t = String(raw || '').trim();
  const go = GO_WORD.test(t), no = !go && NO_WORD.test(t);
  if (!go && !no) return null;
  const bots = [...M.todayList()].reverse().filter(m => m.who === 'bot' && m.kind !== 'typing' && !m.hint);   // 수정 중 안내(hint)는 건너뛰고 그 카드를 본다
  const last = bots[0];
  if (!last || last.demo) return null;
  if (no) {                                   // v5.4b '취소': 바로 앞 카드 → 묻던 질문 → (바로 앞이 '방금 닫았다'는 안내일 때만) 아직 열린 가장 최근 카드 하나
    if (isOpen(last)) return targetOf(last, true);
    if (last.kind === 'text' && ASKING.test(String(last.text || '').trim())) return { mid: last.id, question: true };
    if (!isCancelAck(last)) return { none: true };   // 카드 없는 새 답(조회 결과·안내·못 알아들음) 뒤의 '취소'는 앞의 오래된 카드를 닫지 않는다
    const open = bots.find(isOpen);
    return open ? targetOf(open, true) : { none: true };
  }
  if (go && last.quick?.length === 1 && !last.quickUsed) return { mid: last.id, quick: last.quick[0] };
  if (last.kind === 'card' && last.card?.type === 'proposal' && !last.card.state) return { mid: last.id, proposal: true, cancel: no };
  if (last.kind === 'card' && last.card?.type === 'entry' && !last.card.state) return { mid: last.id, entry: true, cancel: no };
  if (last.kind === 'card' && last.card?.type === 'entry' && last.card.state === 'edit') return { mid: last.id, entry: true, editing: true, cancel: no };   // v5.2 수정 중
  if (last.kind === 'card' && last.card?.type === 'action' && !last.card.state) return { mid: last.id, action: true, cancel: no };   // v5.3 확인 카드
  if (last.kind === 'card' && last.card?.type === 'ask' && !last.card.state) return { mid: last.id, ask: true, cancel: no };         // v5.3 출퇴근 [예][아니오]
  if (no && last.kind === 'text' && ASKING.test(String(last.text || '').trim())) return { mid: last.id, question: true };            // v5.3 묻는 중인 질문만 취소
  return null;
}
/** 직전 답이 사용자에게 묻는 중인가(날짜·시간·종류를 알려 달라는 질문) */
const ASKING = /[?？]\s*$|알려\s*주세요[.!]?\s*$|골라\s*주세요[.!]?\s*$|말씀해\s*주세요[.!]?\s*$|적어\s*주세요[.!]?\s*$|예:\s*\/\S+/;
/** v5.0 등록 양식을 채팅으로 확인: [입력]과 같이 저장하고 결과를 한 줄로 답한다. "취소"면 저장하지 않는다. */
async function entryByChat(mid, cancel, editing = false) {
  const m = M.find(mid);
  if (cancel) { await EN.action(mid, 'cancel'); return M.bot(`등록하지 않았습니다.${m?.card?.entry && !m.card.form ? ' ' + EN.summaryOf(m.card.entry) : ''}`); }
  if (editing) {                              // v5.2 수정 중 "입력해": 고친 값이 맞으면 적용 후 저장, 아니면 한 줄 안내(값은 그대로 둔다)
    await EN.action(mid, 'apply');
    if (m?.card?.state === 'edit') {
      const h = M.bot((m.card.form ? `아직 빈칸이 있어요. ${m.card.err || ''} 양식을 채운 뒤 [입력]을 누르거나 다시 '입력'이라고 답해 주세요.`
        : `아직 고치는 중이에요. ${m.card.err || ''} 값을 고친 뒤 [수정 적용]을 누르거나 다시 '입력'이라고 답해 주세요.`).replace(/\s+/g, ' '));
      h.hint = true; M.save(); return h;
    }
  }
  await EN.action(mid, 'run');
  const c = m?.card;
  if (c?.state === 'done') M.bot(`저장했습니다. ${c.entry ? EN.summaryOf(c.entry) : ''}`.trim());
  else if (c?.err) M.bot('⚠ ' + c.err);
}
/** 말풍선 [실행] 버튼(또는 짧은 대답): 한 번만 실행하고 버튼은 '실행함'으로 바꾼다. */
export async function quickRun(mid, cmd, echo = true) {
  const m = M.find(mid);
  if (!m || m.demo || m.quickUsed || !(m.quick || []).includes(cmd)) return;
  m.quickUsed = cmd; M.save();
  if (echo) M.me(cmd);
  await run(cmd);
}

/** 입력 처리: 입력한 문장(슬래시 명령 포함)은 바로 시스템을 돌리지 않고 서버의 AI(설정 > AI·MCP 연결 > AI 연결)가 먼저 의도를 판단한다
 *  (내부 시스템 처리 / 외부 검색 / 기타). AI 를 쓸 수 없을 때(연결 없음·한도 초과·장애)만 아래 규칙으로 직접 처리한다.
 *  퀵버튼의 출근·퇴근은 입력 문장이 아니므로 run() 으로 바로 실행한다. */
export async function runText(raw, history = []) {
  raw = unwrap(raw.trim());                   // 안내를 따라 (12/2)·[보상]처럼 괄호째 써도 읽는다
  if (raw === '/' || raw === '/도움말') return run('/도움말');
  const go = pendingGo(raw);                  // "실행"·"네"·"입력"·"취소": 직전 답의 [실행] 버튼·제안 카드·등록 양식을 그대로(같은 말을 다시 하지 않게)
  if (go?.quick) return quickRun(go.mid, go.quick, false);
  if (go?.proposal) return proposalAction(go.mid, go.cancel ? 'cancel' : 'run', true);
  if (go?.entry) return entryByChat(go.mid, go.cancel, go.editing);
  if (go?.action) return ACT.act(go.mid, go.cancel ? 'cancel' : 'run', true);
  if (go?.ask) return punch.answer(go.mid, !go.cancel);
  if (go?.question) return M.bot('알겠습니다. 진행하지 않을게요.');
  if (go?.explist) return expense.cancelList(go.mid);
  if (go?.punchAsk) return punch.closeAsk(go.mid);
  if (go?.fixout) return punch.fixAnswer(go.mid, 'cancel');
  if (go?.none) return M.bot('지금 취소할 열린 카드가 없습니다. 이미 저장된 신청을 취소하려면 \'다음 주 월요일 연차 취소해 줘\'처럼 말해 주세요.');      // '취소'는 지금 묻던 것만 접는다(앞의 다른 요청을 꺼내지 않는다)
  if (raw.startsWith('/')) { const done = await slash(raw, history); if (done !== false) return done; }
  if (expense.take(raw)) return;              // 결제 문자·"12/16 택시 12800원"처럼 형식이 분명한 경비 한 줄은 바로 담는다
  return askBot(raw, history, false);         // v5.0 그 밖의 자연어는 화면 규칙보다 서버 AI 가 먼저(재고·PJT·근무·경비 조회도 AI 도구로)
}

/** v5.2 슬래시 명령은 화면이 바로 처리한다(AI 를 거치지 않음, 토큰 없음). AI 에 맡길 것이면 false.
 *  조회(/근무 /PJT /재고 /경비 /대시보드 /도움말, 인자 없는 /자동출퇴근)는 바로, /업무 /일보 는 초안 확인 카드(v5.3),
 *  출퇴근은 지금처럼 위치 확인(예/아니오)으로, /일정 /캘린더 /투두 는 지금 흐름(등록 양식·조회) 그대로.
 *  저장되는 명령(/연차 /반차 /오전반차 /오후반차 /보상휴가 /연장, 인자 있는 /자동출퇴근)은 확인 없이 저장하지 않는다:
 *  제안 카드([실행]·'네')로 보여 주고, 날짜·시간이 없으면 묻는다. 읽지 못한 인자는 AI 에 넘긴다. */
const VIEW_CMDS = ['/근무', '/PJT', '/재고', '/경비', '/대시보드', '/도움말', '/일정', '/캘린더', '/투두', ...PUNCH_CMDS];
async function slash(raw, history) {
  const sp = raw.indexOf(' '), cmd = sp < 0 ? raw : raw.slice(0, sp), arg = sp < 0 ? '' : raw.slice(sp + 1).trim();
  if (!CMDS.some(c => c[0] === cmd)) return false;                       // 없는 명령은 AI 가 뜻을 판단
  if (VIEW_CMDS.includes(cmd) || (cmd === '/자동출퇴근' && !arg)) return run(raw);
  if (cmd === '/업무' || cmd === '/일보') return run(raw);
  if (cmd === '/자동출퇴근') return autoCard(arg);
  if (LEAVE_CMDS.includes(cmd)) {
    if (!arg) return M.bot(cmd === '/반차' ? '오전반차인가요, 오후반차인가요? 날짜와 함께 알려 주세요. 예: /오전반차 12/28 , /오후반차 내일'
      : `언제 쓰실지 날짜를 알려 주세요. 예: ${cmd} 내일${cmd === '/보상휴가' ? ' , /보상휴가 12/24 2시간 늦게출근' : ` , ${cmd} 12/28`}`);
    const p = parseLeave(cmd, arg);
    if (p.err) return /날짜|오전·오후/.test(p.err) ? M.bot(p.err) : false;   // 날짜·반차 구분이 없으면 묻고, 그 밖은 AI 에
    const proposal = { command: cmd, args: arg, summary: leaveTitle(cmd, p.body) };
    return M.card({ type: 'proposal', ...proposal, detail: await leaveDetail(proposal), state: '' });
  }
  if (cmd === '/연장') {
    if (!arg) return M.bot('몇 시간 연장하실지 알려 주세요. 예: /연장 2 , /연장 12/2 19:00~21:00 사유 배포 작업');
    const p = parseOvertime(arg);
    if (p.error) return false;
    const len = p.range ? `${hm2(p.range[0])}~${hm2(p.range[1])}` : `${Math.round(p.hours * 100) / 100}시간`;
    const proposal = { command: '/연장', args: arg, summary: `${mdy(p.date, today())} 연장근무 ${len} 신청${p.reason ? ` · 사유 ${p.reason}` : ''}` };
    return M.card({ type: 'proposal', ...proposal, detail: await otDetail(proposal), state: '' });
  }
  return false;
}
const hm2 = x => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
/** 휴가 제안 카드 제목: 반차는 0.5일 */
function leaveTitle(cmd, b) {
  const d = mdy(b.date, today()), kind = b.type === '보상휴가' ? '보상휴가' : '연차';
  if (b.unit === 'hours') return `${d} 보상휴가 ${b.hours}시간(${b.pos === 'start' ? '늦게 출근' : '일찍 퇴근'}) 신청`;
  if (b.end) return `${d}${b.part === 'pm' ? ' 오후' : ''} ~ ${mdy(b.end, today())}${b.end_part === 'am' ? ' 오전' : ''} ${kind} 신청`;
  if (b.part === 'am' || b.part === 'pm') return `${d} ${kind === '보상휴가' ? '보상휴가 ' : ''}${b.part === 'am' ? '오전반차' : '오후반차'} 0.5일 신청`;
  return `${d} ${kind} 1일 신청`;
}
/** 인자 있는 /자동출퇴근: 바로 저장하지 않고 바뀔 내용(전 → 후)을 제안 카드로. 잘못된 인자면 그 이유만 알린다. */
async function autoCard(arg) {
  let detail;
  try { detail = await post('/attendance/auto/preview', { args: arg }); } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
  return M.card({ type: 'proposal', command: '/자동출퇴근', args: arg, summary: `자동 출퇴근 설정 바꾸기: ${arg}`, detail, state: '' });
}

/** v5.0 AI 를 쓸 수 없을 때(연결 없음·한도 초과·장애)만 쓰는 화면 규칙: 예전에 AI 앞에서 가로채던 조회들. 처리하면 true. */
async function localRule(raw) {
  if (dash.wants(raw)) { await dash.ask(raw); return true; }
  const ws = workScope(raw);
  if (ws) { await workReport(ws); return true; }
  if (/이번\s*달\s*경비|이달\s*경비|경비\s*(리스트|내역)/.test(raw)) { expense.openList(); return true; }
  if (await stock.fromText(raw)) return true;
  return pjt.fromText(raw);
}

// ---------- v4.91 근무 기록(오늘·이번 주·이번 달) · v4.94 지난주·N월 N째/마지막 주·지난달·N월·소정 미달 주 ----------
const PERIODS = [[/이번\s*달|이달|금월|월간|한\s*달/, 'month'], [/이번\s*주|금주|주간|일주일/, 'week'], [/오늘|금일/, 'today']];
const WORK_TOPIC = /근무|근로|출퇴근|근태|일한|일했/;
const WORK_ASK = /기록|현황|내역|시간|내용|요약|상황|몇|얼마|보여|알려|확인|있|\?|[은는가]\s*[?.!]?\s*$|(근무|근태|근로|출퇴근)\s*[.!]?\s*$/;
const NOT_ASK = /할게|할래|해\s*줘|하자|찍어|등록|신청|정정|연장|취소|켜|꺼|자동|님|씨|팀장|과장|부장|차장|대리|사원|대표|팀원/;
const SHORT = /소정.*(못|미달|부족|모자|안된|덜)|(못|덜)채운주|미달/;
const NTH = { 첫: 1, 첫째: 1, 첫번째: 1, 둘째: 2, 두번째: 2, 셋째: 3, 세번째: 3, 넷째: 4, 네번째: 4, 다섯째: 5, 다섯번째: 5 };
const SLASH_SCOPE = { '오늘': 'today', '주간': 'week', '이번주': 'week', '월간': 'month', '이번달': 'month', '지난주': 'week:-1', '지지난주': 'week:-2', '지난달': 'month:-1', '미달': 'short' };
const q = (scope, o = {}) => ({ scope, ...o });
/** 질문 → 조회 조건 {scope, off?, month?, nth?, weeks?, since?}. 다른 사람·명령형·근무와 무관한 말은 null(AI 로).
 *  "오늘 근무기록은?" · "지난주 근무 현황?" · "10월 마지막주 근무는?" · "지난달 근무" · "11월 근무 현황"
 *  · "소정근로시간 못 채운 주 있어? 11월 이후" · /근무 오늘|주간|월간|지난주|지난달|미달 */
export function workScope(raw) {
  const t = String(raw || '').trim();
  const sl = t.match(/^\/근무(?:\s+(\S+))?$/);
  if (sl) {
    const key = (sl[1] || '오늘').replace(/\s/g, '');
    if (!SLASH_SCOPE[key]) return q('bad', { arg: sl[1] });                   // v5.4c 모르는 기간을 오늘로 바꾸지 않는다
    const [s, off] = SLASH_SCOPE[key].split(':');
    return q(s, off ? { off: +off } : {});
  }
  if (t.startsWith('/') || t.length > 50 || !WORK_TOPIC.test(t) || !WORK_ASK.test(t) || NOT_ASK.test(t)) return null;
  const sp = t.replace(/\s+/g, '');
  const mon = sp.match(/(1[0-2]|[1-9])월/);
  if (SHORT.test(sp)) {
    const since = sp.match(/(1[0-2]|[1-9])월(이후|부터|~|달부터)/);
    const wk = sp.match(/최근(\d{1,2})주/);
    return q('short', since ? { since: +since[1] } : wk ? { weeks: Math.min(26, +wk[1]) } : mon ? { since: +mon[1] } : {});
  }
  if (/지지난\s*주|지지난주/.test(sp)) return q('week', { off: -2 });
  if (/지난주|저번주|전주|지난\s*주/.test(sp)) return q('week', { off: -1 });
  if (/지난달|저번달|전월|지난\s*달/.test(sp)) return q('month', { off: -1 });
  if (mon) {
    if (/월\d{1,2}일/.test(sp)) return null;           // 특정 날짜는 AI 조회로
    if (/마지막주|막주|말주/.test(sp)) return q('week', { month: +mon[1], nth: 'last' });
    const n = sp.match(/월(첫째|첫번째|첫|둘째|두번째|셋째|세번째|넷째|네번째|다섯째|다섯번째|[1-5])(번째|째)?주/);
    if (n) return q('week', { month: +mon[1], nth: NTH[n[1]] || +n[1] });
    return q('month', { month: +mon[1] });
  }
  const hit = PERIODS.find(([re]) => re.test(t));
  return hit ? q(hit[1]) : null;
}
/** v4.92 근무 기록 카드에서 장소를 누르면 그 기록의 지도를 열고, 같은 장소를 다시 누르면 닫는다(다른 장소면 그쪽으로 바꿈). */
export function toggleWorkMap(mid, i) {
  const m = M.find(mid);
  if (!m || m.card?.type !== 'work') return;
  const n = Number(i);
  m.card.map = m.card.map === n ? null : n;
  M.save();
}
async function workReport(w) {
  const typing = M.push({ who: 'bot', kind: 'typing', text: '근무 기록을 불러오는 중…' });
  globalThis.dispatchEvent(new Event('wh:render'));
  try {
    const qs = new URLSearchParams(Object.entries(typeof w === 'string' ? { scope: w } : w).map(([k, v]) => [k, String(v)]));
    const data = await get('/attendance/report?' + qs);
    M.remove(typing.id);
    M.card({ type: 'work', data });
  } catch (e) {
    M.remove(typing.id);
    if (e.status === 401) throw e;
    M.bot('⚠ ' + e.message);
  }
}

/** 일반 질문 답변의 [구글 검색을 해드릴까요?] — 같은 질문을 일반 질문으로 유지한 채 웹 검색을 강제한다. */
export function askSearch(text, history = []) {
  return askBot(text, history, true);
}

/** AI 를 쓸 수 없을 때의 직접 처리: 슬래시 명령·출근/퇴근 단어만 해석한다(그 밖에는 서버의 일반 챗봇 답변을 그대로 둠). */
const localOf = raw => (raw.startsWith('/') ? raw : SIMPLE_WORD.test(raw) ? '/' + raw.match(SIMPLE_WORD)[1] : null);

/** 자연어 질문: 서버가 시스템 질문/일반 질문을 판단하고, 답을 스트리밍(SSE)으로 보낸다. 글자가 도착하는 대로 말풍선에 쓴다. */
async function askBot(text, history, forceSearch) {
  const charting = /차트|그래프|트렌드|트랜드|파이|도넛|산점|상관|히트맵|히스토그램/.test(text);
  const typing = M.push({ who: 'bot', kind: 'typing', charting });
  const redraw = () => globalThis.dispatchEvent(new Event('wh:render'));
  redraw();                                                  // 첫 이벤트가 오기 전까지 '생각 중' 표시
  let m = null, proposal = null, fb = false, board = null;
  const acts = [];
  const start = mode => {
    M.remove(typing.id);
    m = M.push({ who: 'bot', kind: 'text', text: '', streaming: true, charting, src: mode === 'claude' ? 'claude' : 'basic', route: 'system', searches: [], sources: [] });
    redraw();
  };
  try {
    const local = await localInfo(today()).catch(() => ({}));          // v4.76: 이 기기에만 있는 내 일정·투두·경비(조회 질문용)
    await streamPost('/bot/stream', { text, history, force_search: !!forceSearch, local }, ev => {
      if (ev.type === 'meta') {
        if (ev.notice) M.sys(ev.notice);
        if (ev.mode === 'fallback') fb = true;
        start(ev.mode);
      } else if (!m) return;
      else if (ev.type === 'route') { m.route = ev.route; m.web = ev.route === 'general'; M.refresh(m); }
      else if (ev.type === 'fallback') { fb = true; m.src = 'basic'; M.refresh(m); }
      else if (ev.type === 'reset') { m.text = ''; M.refresh(m); }
      else if (ev.type === 'text') { m.text += ev.text; M.refresh(m); }
      else if (ev.type === 'search') { m.searches.push(ev.query); m.searchOffer = false; M.refresh(m); }
      else if (ev.type === 'search_offer') { m.searchOffer = true; m.searchFor = ev.query || text; M.refresh(m); }
      else if (ev.type === 'sources') { for (const s of ev.items) if (!m.sources.some(x => x.url === s.url)) m.sources.push(s); M.refresh(m); }
      else if (ev.type === 'proposal') proposal = ev.proposal;
      else if (ev.type === 'action') acts.push(ev.action);                     // v5.3 확인 카드(투두 완료·일정 삭제·취소·업무 기록 …)
      else if (ev.type === 'dashboard') board = ev.spec;                        // v5.0 AI 가 고른 본인 대시보드
      else if (ev.type === 'date_pick') { m.datePick = ev.pick; M.refresh(m); }
      else if (ev.type === 'note') M.sys(ev.text);
      else if (ev.type === 'error') { m.text += (m.text ? '\n\n' : '') + '⚠ ' + ev.message; M.refresh(m); }
      else if (ev.type === 'done') {
        if (ev.truncated) M.sys('입력이 너무 길어 앞부분만 사용했습니다.');
        if (m && ev.by) { m.by = ev.by; M.refresh(m); }                              // 실제로 답한 AI 연결 이름
        if (m && !m.text && !(m.searches || []).length) { M.remove(m.id); m = null; }   // 알림만 있는 경우 빈 말풍선은 두지 않는다
      }
    });
  } catch (e) {
    if (e.status === 401) { M.remove(typing.id); throw e; }
    fb = true;                                  // v5.2 요청이 실패해도(서버·네트워크) 화면 규칙으로 조회할 수 있는 것은 조회한다
    if (m) m.text += (m.text ? '\n\n' : '') + '⚠ ' + (e.status ? e.message : '응답이 중간에 끊겼습니다. 다시 시도해 주세요.');
    else { M.remove(typing.id); m = M.bot('⚠ ' + e.message); m.src = 'basic'; }
  } finally {
    M.remove(typing.id);
    if (m) {
      m.streaming = false;
      if (!proposal && !acts.length && !fb && m.src === 'claude' && m.route !== 'general') { const qc = quickCmds(m.text); if (qc.length) m.quick = qc; }   // 글로만 안내한 명령에 [실행] 버튼
      M.save();
    }
    const direct = fb ? localOf(text) : null;
    if (direct && m) { M.remove(m.id); M.save(); proposal = null; }         // AI 없이 직접 처리할 입력이면 일반 챗봇 답을 지우고 명령으로 실행
    if (board) dash.show(board, m?.by || '');
    if (proposal && PUNCH_CMDS.includes(proposal.command)) { const cmd = proposal.command; proposal = null; redraw(); await run(cmd); }   // 출퇴근은 곧바로 위치 확인(예/아니오)으로
    else if (proposal && proposal.command === '/자동출퇴근' && !proposal.args) { proposal = null; redraw(); await run('/자동출퇴근'); }   // 설정 보기는 바꾸는 것이 없어 바로
    else if (proposal?.entry) EN.show(proposal.entry, proposal);           // v4.96 일정·투두 등록 양식 카드(v5.5 form 이면 빈칸 양식)
    else if (proposal && LEAVE_CMDS.includes(proposal.command)) M.card({ type: 'proposal', ...proposal, detail: await leaveDetail(proposal), state: '' });
    else if (proposal?.command === '/연장') M.card({ type: 'proposal', ...proposal, detail: await otDetail(proposal), state: '' });
    else if (proposal) M.card({ type: 'proposal', ...proposal, state: '' });
    if (!direct) for (const a of acts) ACT.show(a);
    redraw();
    if (direct) await run(direct);
    else if (fb && !proposal && !board) {                                   // AI 없이 답한 경우에만 예전 화면 규칙으로 조회
      const fm = m;
      if (await localRule(text)) { if (fm) M.remove(fm.id); M.save(); redraw(); }
    }
  }
}

/** 제안 카드의 [실행]/[취소]. byChat: 채팅의 "네"·"취소"로 확인한 경우(취소도 한 줄 답한다). */
export async function proposalAction(mid, what, byChat = false) {
  const m = M.find(mid);
  if (!m || m.demo || m.card.state) return;
  if (what === 'run' && m.card.detail?.blocked) return M.bot('이 내용으로는 신청할 수 없습니다. ' + (m.card.detail.after?.[0] || ''));
  m.card.state = what === 'run' ? 'run' : 'cancel'; M.save();
  if (what !== 'run') return byChat ? M.bot(`진행하지 않았습니다. ${m.card.summary || ''}`.trim()) : undefined;
  const line = m.card.command + (m.card.args ? ' ' + m.card.args : '');
  M.me(line);
  await run(line);
}

export async function run(raw) {
  const sp = raw.indexOf(' '), cmd = sp < 0 ? raw : raw.slice(0, sp), arg = sp < 0 ? '' : raw.slice(sp + 1).trim();
  const def = CMDS.find(c => c[0] === cmd);
  if (!def) return M.bot(`'${cmd}' 은(는) 없는 명령어입니다. /도움말 로 목록을 확인하세요.`);
  if (cmd === '/도움말') return M.card({ type: 'help' });
  if (cmd === '/경비') return arg ? (expense.take(arg, true) || expense.armAdd()) : expense.openList();
  if (cmd === '/대시보드') return dash.ask(raw);
  if (cmd === '/PJT') {
    if (/등록/.test(arg)) return pjt.openReg();
    if (/수행|연결|방/.test(arg)) return pjt.openRun();
    return pjt.lookup();
  }
  if (cmd === '/재고') {
    if (/입고/.test(arg)) return stock.openMove('in');
    if (/불출|출고/.test(arg)) return stock.openMove('out');
    if (/등록/.test(arg)) return stock.openReg();
    return stock.lookup(arg);
  }
  if (cmd === '/캘린더' || cmd === '/일정') return askBot(arg ? `일정 ${arg}` : '내일 일정 등록', [], false);
  if (cmd === '/투두') return arg ? askBot(`투두 ${arg}`, [], false) : todoList();      // v5.4 인자 없는 /투두 는 서버 목록을 바로(AI 없음)
  if (cmd === '/업무' || cmd === '/일보') {                                  // v5.3 초안 확인 카드(저장은 [저장] 뒤)
    try { return await ACT.preview(cmd === '/업무' ? 'worklog' : 'daily_report', arg); } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
  }
  if (!def[2]) return M.card({ type: 'planned', name: PLANNED_NOTE[cmd] });
  if (KIND_OF[cmd]) return punch.start(KIND_OF[cmd]);
  if (cmd === '/퇴근정정') return punch.fixStart();
  if (cmd === '/근무') {
    const ws = workScope(raw);
    if (ws?.scope === 'bad') return M.bot(`알 수 없는 기간입니다: ${ws.arg}. /근무 뒤에는 ${Object.keys(SLASH_SCOPE).join('·')} 중 하나를 적어 주세요. 예: /근무 지지난주`);
    return workReport(ws || 'today');
  }
  if (cmd === '/자동출퇴근') {
    try { return arg ? await auto.apply(arg) : await auto.show(); } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
  }
  if (LEAVE_CMDS.includes(cmd)) return leave(cmd, arg);
  if (cmd === '/연장') return overtime(arg);
}

/** v5.4 남은 투두(서버 GET /todos). AI 한도와 관계없이 보여 준다. */
async function todoList() {
  try {
    const left = (await get('/todos')).filter(t => !t.done);
    if (!left.length) return M.bot('남은 투두가 없습니다.');
    const due = t => (t.due ? ` (기한 ${mdy(t.due, today())})` : '');
    return M.bot(`남은 투두 ${left.length}건입니다.\n` + left.slice(0, 15).map(t => `- ${t.title || '(제목 없음)'}${due(t)}${t.kind === 'assigned' ? ' · 지시받음' : ''}`).join('\n')
      + (left.length > 15 ? `\n… 외 ${left.length - 15}건` : '') + "\n완료는 '○○ 투두 완료'처럼 말하면 확인 카드로 처리해요.");
  } catch (e) { if (e.status === 401) throw e; return M.bot('⚠ ' + e.message); }
}

export const LEAVE_CMDS = ['/연차', '/반차', '/오전반차', '/오후반차', '/보상휴가'];
const partOf = toks => (toks.some(t => t.startsWith('오전')) ? 'am' : toks.some(t => t.startsWith('오후')) ? 'pm' : null);
/** v4.98 휴가 명령 → POST /leaves 본문. 못 읽으면 { err }.
 *  /연차 12/24 [보상] · /연차 12/24 오전 · /오전반차 12/28 · /연차 12/23 오후 ~ 12/26 오전 [보상](여러 날, 첫날 오후반차·끝날 오전반차는 선택)
 *  /보상휴가 12/24 [종일|오전|오후] · /보상휴가 12/24 1.5시간 [늦게출근|일찍퇴근](30분 단위, 기본 일찍 퇴근) */
export function parseLeave(cmd, arg, base = today()) {
  let s = String(arg || '').replace(/부터/g, ' ~ ').replace(/까지/g, ' ').replace(/[–—]/g, '~').replace(/(\d{1,2})월\s+(\d{1,2})/g, '$1월$2');
  const type = cmd === '/보상휴가' || /보상/.test(s) ? '보상휴가' : '연차';
  let hours = null;
  const hh = s.match(/(\d+(?:\.\d+)?)\s*(?:시간|h)(?:\s*(30)\s*분|\s*(반))?/i);
  if (hh) { hours = +hh[1] + (hh[2] || hh[3] ? 0.5 : 0); s = s.replace(hh[0], ' '); }
  else { const mm = s.match(/(^|\s)30\s*분/); if (mm) { hours = 0.5; s = s.replace(mm[0], ' '); } }
  const [L, R] = s.split('~').map(x => x.trim().split(/\s+/).filter(Boolean));
  const d1 = parseDate((L || []).find(t => parseDate(t, base)), base);
  const d2 = R ? parseDate(R.find(t => parseDate(t, base)), base) : null;
  const ex = cmd === '/보상휴가' ? '/보상휴가 12/24 2시간 늦게출근' : `${cmd} 12/28`;
  if (!d1) return { err: `언제 쓰실지 날짜를 알려 주세요. 예: ${cmd} 내일 , ${ex}${cmd === '/연차' ? ' , /연차 12/23 오후 ~ 12/26 오전' : ''}` };
  if (R && !d2) return { err: '끝 날짜를 알려 주세요. 예: /연차 12/23 오후 ~ 12/26 오전' };
  const body = { type, date: d1 };
  if (hours != null) {
    if (type !== '보상휴가') return { err: '시간 단위는 보상휴가만 쓸 수 있어요. 예: /보상휴가 12/24 1.5시간 늦게출근' };
    if (d2 && d2 !== d1) return { err: '시간 단위 보상휴가는 하루씩 신청해 주세요.' };
    return { body: { ...body, unit: 'hours', hours, pos: /늦|출근/.test(s) ? 'start' : 'end' } };
  }
  if (d2 && d2 !== d1) {
    if (cmd === '/오전반차' || cmd === '/오후반차' || cmd === '/반차') return { err: '여러 날 휴가는 /연차 12/23 오후 ~ 12/26 오전 처럼 입력해 주세요(첫날 오후반차·끝날 오전반차는 선택).' };
    if (d2 < d1) return { err: '끝 날짜가 시작 날짜보다 앞입니다.' };
    const p1 = partOf(L), p2 = partOf(R);
    if (p1 === 'am' || p2 === 'pm') return { err: '여러 날 휴가의 첫날은 종일 또는 오후반차, 마지막 날은 종일 또는 오전반차입니다. 예: /연차 12/23 오후 ~ 12/26 오전' };
    return { body: { ...body, end: d2, part: p1 || 'day', end_part: p2 || 'day' } };
  }
  const part = cmd === '/오전반차' ? 'am' : cmd === '/오후반차' ? 'pm' : partOf(L);
  if (cmd === '/반차' && !part) return { err: '반차는 오전·오후를 알려 주세요. 예: /오전반차 12/28 , /오후반차 내일' };
  return { body: { ...body, part: part || 'day' } };
}

async function leave(cmd, arg) {
  const p = parseLeave(cmd, arg);
  if (p.err) return M.bot(p.err);
  try {
    const r = await post('/leaves', p.body);
    M.card({ type: 'leave', kind: p.body.type, id: r.id, date: r.date, summary: r.summary, items: r.items, balance: r.balance, warn: r.warn || '', state: '' });
  } catch (e) { if (e.status === 401) throw e; M.bot('⚠ ' + e.message); }
}

/** v4.98 휴가 카드의 [신청 취소]: 같은 신청(여러 날 묶음)을 취소한다. 승인된 건은 잔여가 돌아온다. */
export async function cancelLeave(mid) {
  const m = M.find(mid);
  if (!m || m.card?.type !== 'leave' || !m.card.id || m.card.state) return;
  try {
    const r = await post(`/leaves/${m.card.id}/cancel`);
    m.card.state = 'cancel'; m.card.cancelNote = r.kept ? `${r.cancelled}일 취소 · 지난 ${r.kept}일은 그대로(관리자에게 요청)` : ''; M.save();
  } catch (e) { if (e.status === 401) throw e; M.bot('⚠ ' + e.message); }
}

/** v4.98 AI 의 휴가 제안 카드: 실행 전에 서버 미리 보기로 날짜별 내역과 '지금 잔여 → 승인 뒤 잔여'를 붙인다. */
async function leaveDetail(proposal) {
  const p = parseLeave(proposal.command, proposal.args || '');
  if (p.err) return null;
  try {
    const v = await post('/leaves/preview', p.body), b = v.balance, u = b.unit;
    return { changed: true, before: [`${b.type} 잔여 ${b.now}${u}${b.pending ? ` (대기 중 다른 신청 ${b.pending}${u})` : ''}`], after: [`${v.summary}`, `모두 승인되면 ${b.type} 잔여 ${b.after}${u}`, ...(v.warn ? ['⚠ ' + v.warn] : [])], leave: true };
  } catch (e) { return e.status === 401 ? null : { changed: false, blocked: e.status >= 400 && e.status < 500, after: ['⚠ ' + e.message], leave: true }; }
}

/** /연장 [날짜] 시간 [사유 내용]  |  /연장 [날짜] HH:MM~HH:MM [사유 내용]
 *  날짜: 오늘·내일·모레·어제·M/D·11월29일·YYYY-MM-DD(없으면 오늘). 시간: 2 · 1.5 · 2시간 · 30분 · 1시간 30분 · 1시간 반.
 *  시간만 주면 그 날 근로제도의 퇴근 시각부터 그 시간만큼. 알 수 없는 말이 섞이면 추측하지 않고 사용법을 알려 준다. */
export function parseOvertime(arg, base = today()) {
  let date = null, hours = null, range = null, s = String(arg || '').trim(), reason = '';
  const rs = s.match(/(?:^|\s)(?:사유|이유)(?:는|은)?\s*[:：]?\s*(.*)$/);
  if (rs) { reason = rs[1].trim(); s = s.slice(0, rs.index); }
  s = s.replace(/\s*[~–—]\s*/g, '~').replace(/(\d{1,2})월\s+(\d{1,2})/g, '$1월$2');
  const span = s.match(/(?:^|\s)(?:(\d+(?:\.\d+)?)\s*시간(?:\s*(\d{1,2})\s*분|\s*(반))?|(\d{1,3})\s*분)(?=\s|$)/);
  if (span) {
    hours = span[4] ? +span[4] / 60 : +span[1] + (span[2] ? +span[2] / 60 : span[3] ? 0.5 : 0);
    s = s.replace(span[0], ' ');
  }
  const toks = s.split(/\s+/).filter(Boolean);
  // '1.5' 는 날짜(1월 5일)로도 읽힌다: 시간을 따로 말하지 않았으면 1.5시간이다('12.2 3' 의 12.2 는 날짜)
  const dec = toks.find(t => /^\d{1,2}\.\d+$/.test(t));
  if (dec && hours == null && !toks.some(t => t.includes('~') || /^\d+(?:\.\d+)?h?$/i.test(t) && t !== dec)) { hours = +dec; toks.splice(toks.indexOf(dec), 1); }
  for (const [i, t] of toks.entries()) {
    let m;
    if (!range && (m = t.match(/^(\d{1,2}):(\d{2})~(\d{1,2}):(\d{2})$/))) { range = [+m[1] * 60 + +m[2], +m[3] * 60 + +m[4]]; continue; }
    if (!date && parseDate(t, base)) { date = parseDate(t, base); continue; }
    if (hours == null && (m = t.match(/^(\d+(?:\.\d+)?)h?$/i))) { hours = parseFloat(m[1]); continue; }
    if (range || hours != null) { reason = [toks.slice(i).join(' '), reason].filter(Boolean).join(' '); break; }   // v5.2 시간 뒤에 남은 글은 '사유' 없이도 사유
    return { error: `'${t}' 은(는) 이해하지 못했습니다.` };
  }
  const extra = reason ? { reason } : {};
  if (range) {
    if (hours != null) return { error: '시간 범위와 시간 수 중 하나만 적어 주세요.' };
    if (!(range[1] > range[0]) || range[1] > 24 * 60 || range[1] - range[0] > 12 * 60) return { error: '시간 범위는 시작이 끝보다 빨라야 하고 12시간 이하여야 합니다.' };
    return { date: date || base, range, ...extra };
  }
  if (!(hours > 0 && hours <= 12)) return { error: '연장 시간은 0 초과 12 이하로 알려 주세요.' };
  return { date: date || base, hours, ...extra };
}

const OT_USAGE = '사용법: /연장 2 · /연장 12/2 1시간 30분 · /연장 11월29일 18:00~21:00 사유 배포 작업 (날짜 생략 시 오늘, 시간만 주면 퇴근 시각부터)';
/** 말한 내용 → POST /ot-requests 본문. 못 읽으면 { err }. */
async function otBody(arg) {
  const p = parseOvertime(arg);
  if (p.error) return { err: `${p.error} ${OT_USAGE}` };
  const f = x => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
  let start, end;
  if (p.range) [start, end] = p.range;
  else {
    const d = await get('/attendance/day');
    const [eh, em] = d.regime.end.split(':').map(Number);
    start = eh * 60 + em; end = start + Math.round(p.hours * 60);
    if (end > 24 * 60) return { err: `퇴근 시각(${f(start)})부터 ${Math.round(p.hours * 100) / 100}시간이면 자정을 넘습니다. 시간 범위로 알려 주세요. 예: /연장 ${p.date} ${f(start)}~23:45` };
  }
  return { body: { date: p.date, start: f(start), end: f(Math.min(end, 24 * 60 - 1)), reason: (p.reason || '').length >= 2 ? p.reason : 'my AI에서 신청' } };
}

async function overtime(arg) {
  try {
    const p = await otBody(arg);
    if (p.err) return M.bot(p.err);
    const r = await post('/ot-requests', p.body);
    M.card({ type: 'ot', id: r.id, date: r.date, day: today(), from: r.from, to: r.to, reason: r.reason, warn: r.warn || '', state: '' });
  } catch (e) { if (e.status === 401) throw e; M.bot('⚠ ' + e.message); }
}

/** AI 의 연장 제안 카드: 실행 전에 실제로 신청될 날짜·시각·사유와 겹침·주의를 보여 준다. */
async function otDetail(proposal) {
  try {
    const p = await otBody(proposal.args || '');
    if (p.err) return { changed: false, blocked: true, after: ['⚠ ' + p.err], leave: true };
    const v = await post('/ot-requests/preview', p.body);
    return { changed: true, before: [`사유: ${p.body.reason}`], after: [`${mdy(v.date, today())} ${v.from}~${v.to}`, ...(v.warn ? ['⚠ ' + v.warn] : [])], leave: true };
  } catch (e) { return e.status === 401 ? null : { changed: false, blocked: e.status >= 400 && e.status < 500, after: ['⚠ ' + e.message], leave: true }; }
}

/** 연장 카드의 [신청 취소] */
export async function cancelOt(mid) {
  const m = M.find(mid);
  if (!m || m.card?.type !== 'ot' || !m.card.id || m.card.state) return;
  try {
    await post(`/ot-requests/${m.card.id}/cancel`);
    m.card.state = 'cancel'; M.save();
  } catch (e) { if (e.status === 401) throw e; M.bot('⚠ ' + e.message); }
}
