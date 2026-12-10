/**
 * [사용 방법 예시] 시연. 고른 한 가지(출근·휴가·연장·캘린더·투두·PJT·경비)를 **모달 안의 대화**로 연출한다(v4.57).
 * 내 대화창에는 아무것도 남기지 않는다(시연 메시지는 이 모듈의 목록에만, 서버·기기 동기화 없음).
 * 입력칸에 글자가 써지고 → 전송 → AI '입력 중…' → 답·카드 순서. 위치 확인·[실행]은 보여 주기만, 확정 양식·경비 체크는 눌러 볼 수 있다.
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { nowIso } from '../core/clock.js';
import { addDays, dayOf, dow, hm, md } from '../core/dates.js';
import * as M from './messages.js';

const VERB = { in: '출근하셨습니다', out: '퇴근하셨습니다', dirIn: '직출근하셨습니다', dirOut: '직퇴근하셨습니다' };
const ASK = { in: '출근하시겠습니까?', out: '퇴근하시겠습니까?', dirIn: '직출근으로 기록하시겠습니까?', dirOut: '직퇴근으로 기록하시겠습니까?' };
const KIND = { in: '출근', out: '퇴근', dirIn: '직출근', dirOut: '직퇴근' };
const STEP = 420;
const HOLD = 900;

// 시연 상태: 모달 열림·재생 중인 예시·시연 메시지(내 대화와 분리)·입력칸에 써지는 글자
const D = { open: false, id: null, list: [], typing: '', done: false, run: 0 };
class Stop extends Error { }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const redraw = () => globalThis.dispatchEvent(new Event('wh:render'));
const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
/** 시연 중 대기. 모달을 닫거나 다른 예시를 시작하면 Stop 으로 끊는다. */
async function wait(ms) {
  const r = D.run;
  await sleep(ms);
  if (r !== D.run || !D.open) throw new Stop();
}
const find = id => D.list.find(m => m.id === id);
let seq = 0;
function add(m) {
  m.id = 'dm' + (++seq);
  m.t = m.t || nowIso();
  m.demo = true;
  D.list.push(m);
  paint();
  return m;
}
const remove = m => { D.list = D.list.filter(x => x !== m); };

/** 모달 안만 다시 그린다(화면 전체를 다시 그리지 않아 깜빡임·스크롤 튐 없음). 모달이 아직 없으면 전체 렌더. */
function paint(stick = true) {
  const log = document.getElementById('demo-log');
  if (!log) return;                                   // 다른 화면에 가 있으면 그리지 않음(돌아오면 상태대로 다시 그림)
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 90;   // 위로 올려 읽는 중이면 초 세기만으로는 끌어내리지 않음
  log.innerHTML = logHtml();
  const foot = document.getElementById('demo-foot');
  if (foot) foot.innerHTML = footHtml();
  if (stick || near) log.scrollTop = log.scrollHeight;
}
export function scrollDemo() { const log = document.getElementById('demo-log'); if (log) log.scrollTop = log.scrollHeight; }
const logHtml = () => D.list.map(M.rowHtml).join('');
const footHtml = () => D.done
  ? `<div class="grow small muted">시연이 끝났습니다. 실제 기록은 남지 않았습니다.</div><button class="btn" data-act="demo-replay">↻ 다시 보기</button><button class="btn btn-p" data-act="demo-close">닫기</button>`
  : `<div class="fld demo-inp${D.typing ? '' : ' muted'}" aria-hidden="true">${D.typing ? esc(D.typing) + '<span class="caret"></span>' : '메시지 입력 · / 명령어'}</div><button class="btn btn-p" disabled aria-hidden="true" tabindex="-1">➤</button>`;

/** 모달 HTML(my AI 화면 맨 끝에 붙는다). */
export function modalHtml() {
  if (!D.open) return '';
  return `<div class="sheet-back" data-act="demo-close" aria-hidden="true"></div>
  <div class="demo-view" role="dialog" aria-modal="true" aria-label="사용 예시 ${esc(NAMES[D.id] || '')}">
    <div class="sheet-head"><span class="avatar" aria-hidden="true">AI</span><div class="grow" style="min-width:0"><div class="bold trunc">사용 예시 · ${esc(NAMES[D.id] || '')}</div><div class="small muted trunc">연출 화면 · 실제 기록은 남지 않습니다</div></div>
      <button class="btn" data-act="demo-close" data-esc="1" aria-label="사용 예시 닫기">✕</button></div>
    <div id="demo-log" class="demo-log" role="log" aria-live="polite">${logHtml()}</div>
    <div id="demo-foot" class="demo-foot">${footHtml()}</div></div>`;
}
export const isOpen = () => D.open;
export function close() {
  D.open = false; D.run++; D.list = []; D.typing = ''; D.done = false;
  for (const w of [...slipWaits.values()]) w.cleanup();
}
const nextWorkday = base => {
  let d = addDays(base, 1);
  while (dow(d) === 0 || dow(d) === 6) d = addDays(d, 1);
  return d;
};
const at = (day, hhmm) => `${day}T${hhmm}:00+09:00`;
const nextDow = (base, want) => { let d = base; for (let i = 0; i < 7; i++) { if (dow(d) === want) return d; d = addDays(d, 1); } return base; };

const slipWaits = new Map();
/** 내가 말하기: 입력칸에 글자가 써지고 → 전송된 말풍선. 긴 글(문자 붙여넣기)은 한 번에 붙여 넣는다. */
async function me(text) {
  if (!reduced() && text.length <= 80) {
    const step = Math.max(1, Math.ceil(text.length / 28));          // 길어도 1초 안팎
    for (let i = step; i < text.length; i += step) { D.typing = text.slice(0, i); paintFoot(); await wait(32); }
  }
  D.typing = text; paintFoot(); await wait(260);
  D.typing = '';
  add({ who: 'me', kind: 'text', text });
}
const paintFoot = () => { const f = document.getElementById('demo-foot'); if (f) f.innerHTML = footHtml(); };
/** AI 답: '생각 중' 표시 → 답 말풍선 */
async function ai(text) {
  const t = add({ kind: 'typing' });
  await wait(Math.min(1100, 450 + text.length * 4));
  remove(t);
  add({ who: 'bot', kind: 'text', text, src: 'claude', route: 'system' });
}
const card = c => add({ who: 'bot', kind: 'card', card: c });
const sys = text => add({ kind: 'system', text });
const beat = ms => wait(ms);

/** 출근·퇴근·직출근·직퇴근: 안내 한 줄 → 위치 확인 카드 → [예] → 기록 결과 */
async function punchScene(s) {
  await beat(STEP);
  await me(s.utter);
  await beat(STEP);
  await ai('위치를 확인해서 기록을 진행할게요.');
  await beat(STEP);
  const loc = `[현재위치(${s.place}) · GPS 기반 확인]`;
  const tail = s.direct ? ' 관리자 확인 대기가 되며, 확인이 없으면 자동 승인됩니다.' : '';
  const ask = card({ type: 'ask', kind: s.kind, text: `${s.who}은 일반직입니다. ${loc} ${ASK[s.kind]}${tail}`, place: s.place, state: '' });
  await beat(HOLD);
  ask.card.state = 'yes';
  paint();
  await beat(STEP);
  const pending = s.direct ? ' 관리자 확인 대기입니다(확인이 없으면 자동 승인).' : '';
  await ai(`${hm(s.t)} ${s.who} [${s.place}]로 ${VERB[s.kind]}.${pending}`);
  card({ type: 'punch', r: { t: s.t, kind_name: KIND[s.kind], status: s.direct ? '확인대기' : '정상', site: s.site, dist: s.dist } });
  if (s.summary) card({ type: 'summary', ...s.summary });
  await beat(STEP);
}

/** 등록·수정 직전 확정 양식. 확인·수정·취소, 5초가 지나면 확인으로 등록한다. */
function offerSlip(spec) {
  const m = card({
    type: 'slip', title: spec.title, kicker: spec.kicker || 'CONFIRMATION', meta: spec.meta || '',
    rows: spec.rows, state: '', left: 5, how: '', listId: spec.listId || '',
  });
  return new Promise(resolve => {
    const finish = (state, how) => {
      const cur = find(m.id);
      const wait = slipWaits.get(m.id);
      if (!cur || cur.card.state) { wait?.cleanup(); return; }
      cur.card.state = state;
      cur.card.how = how;
      if (state === 'edit' && cur.card.listId) {
        const list = find(cur.card.listId);
        if (list?.card?.type === 'explist') list.card.confirmed = false;
      }
      paint();
      wait?.cleanup();
      resolve({ state, how });
    };
    const iv = setInterval(() => {
      const cur = find(m.id);
      if (!cur || cur.card.state) { slipWaits.get(m.id)?.cleanup(); return; }
      cur.card.left -= 1;
      if (cur.card.left <= 0) finish('ok', 'auto');
      else paint(false);
    }, 1000);
    slipWaits.set(m.id, { cleanup: () => { clearInterval(iv); slipWaits.delete(m.id); }, finish });
  });
}

export function slipAct(mid, what) {
  const wait = slipWaits.get(mid);
  const state = what === 'ok' ? 'ok' : what === 'edit' ? 'edit' : 'cancel';
  if (wait) { wait.finish(state, 'user'); return; }
  const m = find(mid);
  if (!m || m.card?.type !== 'slip' || m.card.state) return;
  m.card.state = state;
  m.card.how = 'user';
  if (state === 'edit' && m.card.listId) {
    const list = find(m.card.listId);
    if (list?.card?.type === 'explist') list.card.confirmed = false;
  }
  paint();
}

const slipText = r => r.state === 'cancel' ? '취소했습니다. 등록하지 않았습니다.'
  : r.state === 'edit' ? '수정을 선택했습니다. 바꿀 내용을 이어서 말해 주세요.'
  : r.how === 'auto' ? '5초가 지나 확인으로 등록했습니다.' : '확인되어 등록했습니다.';

/** 캘린더·투두·PJT: 말로 요청 → 입력·처리 방법 카드. 저장하지 않는다. */
async function howScene(s) {
  await beat(STEP);
  await me(s.utter);
  await beat(STEP);
  await ai(s.reply);
  await beat(STEP);
  card({ type: 'how', title: s.title, lead: s.lead, steps: s.steps, sample: s.sample });
  await beat(STEP);
}

/** 휴가·연장: 안내 → 확정 양식. 확인·수정·취소, 5초가 지나면 확인으로 등록한다. */
async function proposalScene(s) {
  await beat(STEP);
  await me(s.utter);
  await beat(STEP);
  await ai(s.reply);
  await beat(STEP);
  const st = await offerSlip({ title: s.slipTitle, kicker: s.kicker, meta: s.meta, rows: s.rows });
  await ai(slipText(st));
  await beat(STEP);
}

const scenesOf = (who, today, when) => ({
  in: () => punchScene({ utter: '출근할게요', who, kind: 'in', place: '본사', site: '본사', dist: 42, t: at(today, '09:02') }),
  out: () => punchScene({
    utter: '퇴근할게요', who, kind: 'out', place: '본사', site: '본사', dist: 38, t: at(today, '18:05'),
    summary: { in: at(today, '09:02'), out: at(today, '18:05'), worked: 480, week_worked: 1920, week_sched: 2400, week_ot: 0 },
  }),
  dirIn: () => punchScene({ utter: '밖에서 직출근할게', who, kind: 'dirIn', place: '등록되지 않은 위치', site: '본사', dist: 1800, direct: true, t: at(today, '09:10') }),
  dirOut: () => punchScene({
    utter: '직퇴근할게', who, kind: 'dirOut', place: '등록되지 않은 위치', site: '본사', dist: 1760, direct: true, t: at(today, '18:20'),
    summary: { in: at(today, '09:10'), out: at(today, '18:20'), worked: 480, week_worked: 2400, week_sched: 2400, week_ot: 0 },
  }),
  annual: () => proposalScene({
    utter: '내일 연차 쓸게요', reply: `${when} 연차 1일입니다. 아래 양식에서 확인, 수정, 취소를 고르세요.`,
    slipTitle: '휴가 등록', kicker: 'LEAVE', meta: when,
    rows: [['종류', '연차'], ['날짜', when], ['시간', '종일(8h)'], ['상태', '승인 대기'], ['연차 잔여', '11.00일'], ['보상휴가 잔여', '8.0시간']],
  }),
  am: () => proposalScene({
    utter: '내일 오전반차 쓸게요', reply: `${when} 오전반차(4시간)입니다. 아래 양식에서 확인, 수정, 취소를 고르세요.`,
    slipTitle: '휴가 등록', kicker: 'LEAVE', meta: when,
    rows: [['종류', '연차'], ['날짜', when], ['시간', '오전반차(4h)'], ['상태', '승인 대기'], ['연차 잔여', '10.50일'], ['보상휴가 잔여', '8.0시간']],
  }),
  pm: () => proposalScene({
    utter: '내일 오후반차 쓸게요', reply: `${when} 오후반차(4시간)입니다. 아래 양식에서 확인, 수정, 취소를 고르세요.`,
    slipTitle: '휴가 등록', kicker: 'LEAVE', meta: when,
    rows: [['종류', '연차'], ['날짜', when], ['시간', '오후반차(4h)'], ['상태', '승인 대기'], ['연차 잔여', '10.50일'], ['보상휴가 잔여', '8.0시간']],
  }),
  comp: () => proposalScene({
    utter: '내일은 보상휴가로 쉴게요', reply: `${when} 보상휴가 1일입니다. 아래 양식에서 확인, 수정, 취소를 고르세요.`,
    slipTitle: '휴가 등록', kicker: 'LEAVE', meta: when,
    rows: [['종류', '보상휴가'], ['날짜', when], ['시간', '종일(8h)'], ['상태', '승인 대기'], ['연차 잔여', '10.50일'], ['보상휴가 잔여', '0.0시간']],
  }),
  ot: () => proposalScene({
    utter: '오늘 2시간 연장근무 할게', reply: '오늘 18:00부터 2시간입니다. 아래 양식에서 확인, 수정, 취소를 고르세요.',
    slipTitle: '연장근무 신청', kicker: 'OVERTIME', meta: md(today),
    rows: [['날짜', md(today)], ['시간', '18:00~20:00'], ['시간 수', '2시간'], ['상태', '확인하면 승인 대기']],
  }),
  cal: async () => {
    const tom = md(addDays(today, 1));
    const wed = nextDow(today, 3);
    const examples = [
      { label: '미팅 · 회의실 질문', lines: [
        [`${md(today)} 9시 30분부터 10시 30분, 내부 사내미팅. 제목은 주간회의.`,
          '회의실, 함께할 분 정보는 캘린더에 필요하지 않으세요? 회의실은 10층 베란다·라라·그린룸·에어·탈건·휴게실, 11층 1호기·2호기, 세라젬룸 중에서 고르시면 됩니다.'],
        ['10층 그린룸이고, 개발1팀이랑 같이 해.', '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요.'],
      ], slip: { title: '일정 등록', meta: md(today), rows: [['구분', '내부'], ['일정 종류', '사내미팅'], ['제목', '주간회의'], ['시작', md(today) + ' 09:30'], ['종료', md(today) + ' 10:30'], ['회의실', '10층 그린룸'], ['추가 인원', '개발1팀'], ['공개 범위', '전사']] } },
      { label: '선택 항목', lines: [
        [`내일 오후 2시부터 3시, 외부 일반 미팅. 제목은 제품 설명. 10층 라라, 개발1팀도 넣어 줘.`, '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요.'],
      ], slip: { title: '일정 등록', meta: tom, rows: [['구분', '외부'], ['일정 종류', '일반 미팅'], ['제목', '제품 설명'], ['시작', tom + ' 14:00'], ['종료', tom + ' 15:00'], ['회의실', '10층 라라'], ['추가 인원', '개발1팀'], ['공개 범위', '전사']] } },
      { label: '거래처 미팅', lines: [
        ['모레 10시부터 11시, 외부 거래처 미팅. 제목은 견적 협의. 회의실은 11층 1호기.',
          '거래처 정보는 캘린더에 필요하지 않으세요? 명칭을 알려 주시면 이어서 넣겠습니다.'],
        ['부산 고객사야.', '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요.'],
      ], slip: { title: '일정 등록', meta: md(addDays(today, 2)), rows: [['구분', '외부'], ['일정 종류', '거래처 미팅'], ['제목', '견적 협의'], ['시작', md(addDays(today, 2)) + ' 10:00'], ['종료', md(addDays(today, 2)) + ' 11:00'], ['거래처', '부산 고객사'], ['회의실', '11층 1호기'], ['공개 범위', '전사']] } },
      { label: '점검·상주', lines: [
        [`${md(wed)} 종일 외부 상주근무. 제목은 설치 지원, 거래처는 대구 병원. 공개는 내본부로.`, '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요. 방문점검·원격점검도 거래처가 필요하고, 상주·점검은 회의실을 묻지 않습니다.'],
      ], slip: { title: '일정 등록', meta: md(wed), rows: [['구분', '외부'], ['일정 종류', '상주근무'], ['제목', '설치 지원'], ['시간', md(wed) + ' 종일'], ['거래처', '대구 병원'], ['공개 범위', '내본부']] } },
    ];
    for (const ex of examples) {
      sys('예시 · ' + ex.label);
      for (const [ask, answer] of ex.lines) {
        await beat(STEP);
        await me(ask);
        await beat(STEP);
        await ai(answer);
        await beat(STEP);
      }
      if (ex.slip) {
        const st = await offerSlip(ex.slip);
        await ai(slipText(st));
        await beat(STEP);
      }
    }
  },
  todo: async () => {
    const end = md(addDays(today, 2));
    const fri = md(nextDow(today, 5));
    const examples = [
      { label: '내가 하는 일', lines: [
        ['제안서 초안 작성 투두로 남겨줘',
          '날짜는 오늘로 두겠습니다. 제안서 초안은 보통 며칠이 걸리는데, 기간은 어떻게 할까요? 상세히 적을 내용이 있으면 같이 알려 주세요.'],
        ['모레까지 하고, 1차 목차만 잡으면 돼.', '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요. 표준 업무 시간은 임의로 바꾸지 않습니다.'],
      ], slip: { title: '투두 등록', meta: md(today), rows: [['날짜', md(today)], ['기간', md(today) + ' ~ ' + end], ['제목', '제안서 초안 작성'], ['상세', '1차 목차'], ['담당', '내가 하는 일'], ['표준 업무 시간', '8.0hr(WBS)']] } },
      { label: 'WBS 수정', lines: [
        ['그 WBS는 2시간으로 바꿔 줘.', '표준 업무 시간(WBS)은 임의로 수정할 수 없습니다. 8.0hr(WBS)를 유지합니다. 아래 양식은 바꾸지 않은 내용입니다.'],
      ], slip: { title: '투두 수정', kicker: 'TODO REVISION', meta: md(today), rows: [['제목', '제안서 초안 작성'], ['수정 요청', '표준 업무 시간 2시간'], ['처리', '거절'], ['표준 업무 시간', '8.0hr(WBS)']] } },
      { label: '당일', lines: [
        ['회의록 정리해 둬.', '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요.'],
      ], slip: { title: '투두 등록', meta: md(today), rows: [['날짜', md(today)], ['기간', '당일'], ['제목', '회의록 정리'], ['담당', '내가 하는 일'], ['표준 업무 시간', '1.0hr(WBS)']] } },
      { label: '시킨 일', lines: [
        ['김서연에게 견적 비교 투두 시켜 줘. 이번 주 금요일까지.', '정리했습니다. 아래 양식에서 확인, 수정, 취소를 고르세요. 팀원끼리는 서로, 팀장은 팀원에게, 본부장은 팀장이나 팀원에게, 사장·부사장은 전사 누구에게나 시킬 수 있습니다.'],
      ], slip: { title: '투두 등록', meta: md(today) + ' ~ ' + fri, rows: [['날짜', md(today)], ['기간', md(today) + ' ~ ' + fri], ['제목', '견적 비교'], ['담당', '김서연에게 지시'], ['표준 업무 시간', '4.0hr(WBS)']] } },
    ];
    for (const ex of examples) {
      sys('예시 · ' + ex.label);
      for (const [ask, answer] of ex.lines) {
        await beat(STEP);
        await me(ask);
        await beat(STEP);
        await ai(answer);
        await beat(STEP);
      }
      if (ex.slip) {
        const st = await offerSlip(ex.slip);
        await ai(slipText(st));
        await beat(STEP);
      }
    }
  },
  pjt: async () => {
    await howScene({
      utter: '이 프로젝트 할일로 견적 검토 올려줘',
      reply: 'PJT수행의 프로젝트 방에서 할일·발주·에이전트를 처리합니다. 에이전트 제안은 PM이 승인해야 실행됩니다. 등록 내용은 아래 양식에서 확인, 수정, 취소를 고릅니다.',
      title: 'PJT수행 · 처리 방법',
      lead: '견적 검토를 할일로 등록',
      steps: [
        '1. PJT수행 탭에서 프로젝트 대화방을 엽니다.',
        '2. /할일 또는 말풍선을 할일로 등록하면 칸반(할일·진행중·완료)에 올라갑니다.',
        '3. 발주는 /발주 후 PM이 승인해야 예산이 차감됩니다. 80%가 넘으면 경고가 납니다.',
        '4. @에이전트는 읽기와 제안만 하고, PM이 승인해야 실행됩니다.',
      ],
      sample: '/할일 견적 검토',
    });
    const st = await offerSlip({
      title: '할일 등록', kicker: 'PROJECT TASK', meta: 'PJT수행',
      rows: [['할일', '견적 검토'], ['위치', '프로젝트 대화방'], ['칸반', '할일'], ['실행', 'PM 승인 후']],
    });
    await ai(slipText(st));
    await beat(STEP);
  },
  exp: async () => {
    const sms = '[Web발신]\n우리(3440)승인\n김*희님\n3,990원 일시불\n12/01 10:12\n배민클럽_우아한형제\n누적706,462원';
    const lines = [
      [sms, '결재 문자를 확인했습니다. 12/01 10:12, 우리카드, 3,990원 일시불, 배민클럽_우아한형제입니다. 이달 1일부터 말일까지 모아 두겠습니다. 영수증 증빙은 필수가 아닙니다. 있으면 직접 촬영하거나 갤러리에서 올려 주시면 OCR로 맞춰 보겠습니다.'],
      ['영수증은 없어.', '문자만으로 모아 두겠습니다. 증빙은 선택입니다.'],
      ['이번 달 경비 리스트 보여줘.', '모아 둔 10건입니다. 말일에도 이 리스트를 보여 드리고, 그 전에 이렇게 직접 불러올 수도 있습니다. 결산으로 넘길 건만 체크해 주세요.'],
    ];
    for (const [ask, answer] of lines) {
      await beat(STEP);
      await me(ask);
      await beat(STEP);
      await ai(answer);
      await beat(STEP);
    }
    card({
      type: 'explist',
      lead: '모아 둔 10건입니다. 결산으로 넘길 건만 체크해 주세요.',
      month: `${today.slice(0, 4)}년 ${Number(today.slice(5, 7))}월`,
      who,
      confirmed: false,
      items: [
        ['12/01 배민클럽', 3990], ['12/02 스타벅스', 5500], ['12/04 택시', 12800], ['12/06 쿠팡 이츠', 18400], ['12/08 고속도로 통행료', 6200],
        ['12/11 문구', 9700], ['12/14 GS25', 4300], ['12/18 주차', 8000], ['12/22 김밥', 7600], ['12/27 택시', 15200],
      ].map(([label, amt]) => ({ label, amt, on: false })),
    });
    await beat(STEP);
  },
});

const NAMES = {
  in: '출근', out: '퇴근', dirIn: '직출근', dirOut: '직퇴근', annual: '연차', am: '오전반차', pm: '오후반차', comp: '보상휴가', ot: '연장근무',
  cal: '캘린더', todo: '투두', pjt: 'PJT', exp: '경비',
};
const CLOSER = {
  in: '출근은 위치 확인에서 [예]를 눌러야 기록됩니다.',
  out: '퇴근은 위치 확인에서 [예]를 눌러야 기록되고, 이어서 오늘 근태 요약이 나옵니다.',
  dirIn: '직출근은 위치 확인에서 [예]를 누르면 관리자 확인 대기로 기록됩니다.',
  dirOut: '직퇴근은 위치 확인에서 [예]를 누르면 관리자 확인 대기로 기록되고, 이어서 오늘 근태 요약이 나옵니다.',
  ot: '연장근무는 확정 양식에서 확인하면 신청됩니다. 5초 안에 고르지 않으면 확인으로 등록됩니다.',
  cal: '말로 정리한 일정은 확정 양식에서 확인·수정·취소를 고릅니다. 5초 안에 누르지 않으면 확인으로 등록됩니다.',
  todo: '날짜를 말하지 않으면 오늘, 기간을 말하지 않으면 당일입니다. 며칠짜리로 보이면 기간을 물어보고, 제목과 표준 업무 시간(WBS)을 채웁니다. WBS는 임의로 바꾸지 못합니다. 등록과 수정의 마지막은 확정 양식이고, 5초 안에 고르지 않으면 확인으로 등록됩니다.',
  pjt: 'PJT는 PJT수행의 프로젝트 방에서 할일·발주·에이전트 순서로 처리합니다. 할일 등록도 확정 양식에서 확인하고, 5초 안에 고르지 않으면 확인으로 등록됩니다. 실행은 PM 승인 후입니다.',
  exp: '영수증 증빙은 선택입니다. 체크한 뒤 확정하면 내역서가 나옵니다. 내역서에서 확인·수정·취소를 고르고, 5초 안에 누르지 않으면 확인으로 등록됩니다.',
};

const expenseRows = card => {
  const picked = (card.items || []).filter(it => it.on);
  const rows = picked.map(it => [it.label, Number(it.amt).toLocaleString('ko-KR') + '원']);
  const sum = picked.reduce((s, it) => s + it.amt, 0);
  rows.push(['합계', picked.length + '건 · ' + sum.toLocaleString('ko-KR') + '원']);
  return rows;
};

/** 경비 리스트 체크. 확정 양식이 열리기 전에는 금액에 바로 반영되고, 열린 양식도 같이 바뀐다. */
export function toggleExp(mid, index) {
  const m = find(mid);
  const it = m?.card?.type === 'explist' ? m.card.items?.[index] : null;
  if (!it || m.card.confirmed) return;
  it.on = !it.on;
  for (const s of D.list) {
    if (s.card?.type === 'slip' && s.card.listId === mid && !s.card.state) {
      s.card.rows = expenseRows(m.card);
      s.card.left = 5;
    }
  }
  paint();
}

export function confirmExp(mid) {
  const m = find(mid);
  if (m?.card?.type !== 'explist' || m.card.confirmed) return;
  m.card.confirmed = true;
  paint();
  const meta = m.card.month ? m.card.month + (m.card.who ? ' · ' + m.card.who : '') : '';
  offerSlip({ title: '이달의 경비 내역서', kicker: 'EXPENSE STATEMENT', meta, rows: expenseRows(m.card), listId: m.id })
    .then(st => ai(slipText(st))).catch(() => { /* 모달을 닫으면 멈춤 */ });
}

/** id 한 가지를 모달 안 대화로 재생한다. 재생 중 다른 예시·다시 보기를 누르면 처음부터. */
export async function play(id) {
  if (!NAMES[id]) return;
  close();
  Object.assign(D, { open: true, id, list: [], typing: '', done: false });
  const run = D.run;
  redraw();                                            // 모달 띄우기
  try {
    const u = S.user || {};
    const rank = u.hr?.rank ? ' ' + u.hr.rank : '';
    const who = `${u.name || '직원'}${rank}님`;
    const today = dayOf(nowIso());
    const day = nextWorkday(today);
    const scene = scenesOf(who, today, md(day))[id];
    await wait(350);
    await scene();
    sys(CLOSER[id] || '휴가·보상휴가는 확정 양식에서 확인하면 승인 대기로 신청됩니다. 5초 안에 고르지 않으면 확인으로 신청됩니다.');
    D.done = true;
    paint();
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
  } finally {
    if (run === D.run && !D.open) D.list = [];
  }
}
/** 다시 보기 */
export const replay = () => play(D.id);
