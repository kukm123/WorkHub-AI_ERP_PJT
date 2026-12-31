/**
 * my AI (구 '내 공간'): 좌측 채널 · 중앙 대화 · 우측 정보 패널의 메신저 화면.
 * 근태·휴가·연장근무 명령은 실제 서버 API 를 쓰고, 업무·일정·경비는 예정. 대화 기록은 이 브라우저에만 저장된다.
 * 구현 시점: Phase 2
 */
import { get } from '../core/api.js';
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { dayOf, md } from '../core/dates.js';
import { toast } from '../core/toast.js';
import { nowIso } from '../core/clock.js';
import * as punch from '../chat/punch.js';
import * as auto from '../chat/auto.js';
import * as channels from '../chat/channels.js';
import * as cmd from '../chat/commands.js';
import { close as closeDemo, confirmExp, modalHtml as demoModal, replay as replayDemo, scrollDemo, slipAct, toggleExp } from '../chat/demo.js';
import * as expense from '../chat/expense.js';
import * as pjt from '../chat/pjt.js';
import * as stock from '../chat/stock.js';
import * as input from '../chat/input.js';
import * as M from '../chat/messages.js';
import * as dash from '../chat/dash.js';
import * as entry from '../chat/entry.js';
import * as actions from '../chat/actions.js';
import * as orgpick from '../chat/orgpick.js';
import * as panel from '../chat/panel.js';
import * as weekboard from '../chat/weekboard.js';
import * as dm from '../chat/dm.js';
import * as records from '../chat/records.js';
import * as mydocs from '../chat/mydocs.js';
import { ACCEPT } from './pjtDocs.js';
import { isPhone, isStandalone } from '../core/positions.js';
import * as pwa from '../core/pwa.js';

export const fill = true;   // 페이지 영역이 화면 높이를 꽉 채우고 내부에서 스크롤
let draft = '', drawer = null, showPast = false, chipOpen = null, focusInput = false, caretAt = null, keepTop = null;
const SIDE_KEY = 'wh-my-side';
let sideOpen = true;
try { sideOpen = localStorage.getItem(SIDE_KEY) !== '0'; } catch { /* 저장소를 못 쓰면 펼친 채로 */ }

export function reset() { draft = ''; drawer = null; showPast = false; chipOpen = null; focusInput = false; mydocs.docs.reset(); weekboard.reset(); closeDemo(); dash.close(); }

export async function load() {
  await panel.load();                                  // 서버 시각 동기화 후 '오늘'을 정한다
  await weekboard.load(panel.state.day?.date).catch(() => { });
  M.open(S.user.id, dayOf(nowIso()));
  pendingSync = false;
  await Promise.all([
    dm.load(S.user).catch(() => { }),                  // 1:1 대화방 목록(서버)
    running ? null : M.pull().catch(() => { }),        // 다른 기기(웹·휴대폰·앱)에서 나눈 대화를 먼저 받아 온다(오프라인이면 이 기기 사본)
  ]);
  if (!M.todayList().length) await cmd.greetToday();  // 새 날짜의 첫 방문이면 오늘 안내로 시작(v4.83, 지난 대화는 [과거 대화]로)
  watchSync();
  mydocs.resume();                                     // 처리 중이던 내 문서 카드는 상태를 이어서 확인
  const k = globalThis.__autoKind;                     // 자동 출퇴근 알림을 눌러 열림 → 위치 확인 후 자동 기록
  if (k) { globalThis.__autoKind = null; M.sys(`자동 ${k === 'in' ? '출근' : '퇴근'} 알림으로 열었습니다. 위치를 확인합니다.`); task(() => auto.run(k)); }
  watchAuto();
}

/** 자동 출퇴근(A안) 화면 확인: 앱이 화면에 있으면 1분마다 확인 구간·간격을 보고 조용히 자동 기록을 시도한다. */
let autoBound = false;
function watchAuto() {
  if (autoBound || typeof document === 'undefined') return;
  autoBound = true;
  setInterval(() => {
    if (!S.user || S.page !== 'my' || document.hidden || running) return;
    auto.tick().then(async k => {
      if (!k) return;
      await panel.load().catch(() => { });
      globalThis.dispatchEvent(new Event('wh:render'));
    }).catch(() => { });
  }, 60_000);
}

/** 실시간 동기화(v4.40): 서버 알림(/me/events, 롱 폴링)을 기다리다가 내 변경 번호가 바뀌면
 *  my AI 대화와 1:1(목록·열린 방)을 새로 받아 바뀐 경우에만 다시 그린다. 다른 기기·상대의 변화가 1초 안팎에 보인다.
 *  답 생성 등 처리 중에는 my AI 받기를 미뤘다가 끝난 뒤 받는다. 앱으로 돌아올 때도 한 번 받는다. */
let syncBound = false, pendingSync = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function syncNow() {
  if (!S.user || S.page !== 'my') { pendingSync = true; return; }     // 다른 탭: my AI 를 열 때(load) 받는다
  pendingSync = false;
  let changed = false;
  if (running || M.todayList().some(m => m.streaming || m.kind === 'typing')) pendingSync = true;
  else {
    changed = await M.pull().catch(() => false);
    if (changed) {                                     // 휴가·연장 승인/반려 알림이 오면 주간 캘린더·신청 내역도 새로 받는다
      await panel.load().catch(() => { });
      await weekboard.load(panel.state.day?.date).catch(() => { });
    }
  }
  changed = (await dm.refresh().catch(() => false)) || changed;
  if (changed) globalThis.dispatchEvent(new Event('wh:render'));
}
function watchSync() {
  if (syncBound || typeof document === 'undefined') return;
  syncBound = true;
  (async () => {
    let v = null, uid = null;
    for (;;) {
      if (!S.user) { v = null; await sleep(2000); continue; }
      if (uid !== S.user.id) { uid = S.user.id; v = null; }
      try {
        const r = await get('/me/events' + (v == null ? '' : `?v=${v}&t=20`));
        if (uid !== S.user?.id) continue;
        if (v != null && r.v !== v) await syncNow();
        v = r.v;
      } catch { await sleep(3000); }                    // 오프라인·서버 재시작: 잠시 뒤 다시
    }
  })();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
}

/** 과거 대화는 읽기 전용(inert). 단, 내 문서 카드는 [원본·md 보기]·[원본 받기]로 다시 열 수 있게 둔다(v4.66). */
const pastRow = m => (m.card?.type === 'myfile' || m.card?.type === 'dash' ? M.rowHtml(m) : `<div inert class="past-row">${M.rowHtml(m)}</div>`);   // v5.2 지난 대화의 정정 요청·취소·실행 버튼은 숨긴다

export function html() {
  const past = M.pastDays();
  const msgs = M.todayList().map(M.rowHtml).join('');
  const pastHtml = showPast && past.length
    ? `<div class="past">${past.map(d => `<div class="row" style="justify-content:center"><span class="chip">${md(d.day)}</span></div>${d.msgs.map(pastRow).join('')}`).join('')}</div>
       <div class="row" style="justify-content:center"><span class="chip ok">오늘</span></div>` : '';
  const pop = dm.isOpen() ? '' : input.popHtml(draft);
  const dmView = dm.view();
  return `<div class="msgr${sideOpen ? '' : ' side-off'}">${drawer ? '<div class="m-scrim" data-act="chat-close"></div>' : ''}
    ${channels.html(S.user, panel.state, drawer === 'left', { ...dmView, inviteHtml: dm.inviteHtml() })}
    ${dm.isOpen() ? dm.center() : `<section class="m-center" aria-label="my AI 대화">
      <header class="m-head"><button class="btn m-narrow" data-act="chat-drawer" data-side="left" aria-label="채널 목록">≡</button>
        <button class="btn m-side-tog" data-act="side-fold" aria-expanded="false" aria-label="사이드바 펼치기" title="사이드바 펼치기">›</button>
        <div class="grow row m-title" style="min-width:0;flex-wrap:nowrap;gap:.4rem"><div class="bold nw">my AI</div>${panel.aiBadge()}</div>
        <button class="btn m-dash" data-act="chat-chip" data-say="/대시보드" data-quiet="1" title="내 근태·휴가·연장·일정·투두·PJT·경비를 한 화면으로">대시보드</button>
        <button class="btn" data-act="mf-list" aria-label="내 문서" title="올린 문서 목록(원본·md 보기)"><span class="t-long">내 문서</span><span class="t-short" aria-hidden="true">📂</span></button>
        <button class="btn" data-act="chat-past" ${past.length ? '' : 'disabled'} aria-pressed="${showPast}" aria-label="${showPast ? '과거 대화 접기' : '과거 대화' + (past.length ? ` ${past.length}일` : '')}" title="${past.length ? '최근 10일 이내 지난 대화' : '불러올 과거 대화가 없습니다'}"><span class="t-long">${showPast ? '과거 대화 접기' : '과거 대화' + (past.length ? ` (${past.length}일)` : '')}</span><span class="t-short" aria-hidden="true">${showPast ? '접기' : '🕘' + (past.length ? ` ${past.length}일` : '')}</span></button>
        <button class="btn" data-act="chat-clear" aria-label="대화 지우기" title="대화 지우기" data-confirm="my AI 대화(오늘과 과거 대화 전체)를 모든 기기에서 지울까요? (근태·휴가 기록은 지워지지 않습니다)"><span class="t-long">대화 지우기</span><span class="t-short" aria-hidden="true">🗑</span></button>
        <button class="btn m-mid" data-act="chat-drawer" data-side="right" aria-label="정보" title="정보"><span class="t-long">정보</span><span class="t-short" aria-hidden="true">ⓘ</span></button></header>
      ${weekboard.strip()}
      ${isPhone() && !isStandalone() ? `<div class="pwa-bar" role="note">📲 <span class="grow">GPS 출퇴근은 휴대폰에 <b>설치한 앱</b>에서만 됩니다. 브라우저에서는 시간만 기록돼요.</span><button class="btn btn-p tiny" data-act="pwa-install">앱 설치</button></div>` : ''}
      ${mydocs.docs.mdSheet()}${mydocs.listHtml()}${mydocs.docs.dropHint()}
      <div id="m-chat" class="m-chat" role="log" aria-live="polite">${pastHtml}<div class="row" style="justify-content:center"><span class="chip">오늘 ${esc(dayOf(nowIso()))}</span></div>${msgs}</div>
      <footer class="m-foot"><div id="m-pop" class="m-pop" style="display:${pop ? 'block' : 'none'}">${pop}</div>
        ${input.chipsHtml(chipOpen)}
        ${records.menuHtml()}
        ${mydocs.docs.uploadPanel({})}
        <div class="m-input"><div class="inp-wrap"><textarea id="inp" rows="1" class="fld" enterkeyhint="enter" data-enter="chat-send" aria-label="메시지 입력" placeholder="메시지 입력 · / 명령어">${esc(draft)}</textarea><div id="inp-guide" class="fld inp-guide" aria-hidden="true">${input.guideHtml(draft)}</div></div>
          ${records.buttonHtml()}
          <button class="btn m-icon" data-act="fd-pick" title="문서 올리기 · 텍스트(md) 변환 → 300자 요약 (대화창에 끌어다 놓아도 됩니다)" aria-label="문서 올리기">📎</button><input type="file" id="fd-file" accept="${ACCEPT}" hidden>
          <button class="btn btn-p m-send" data-act="chat-send" aria-label="전송"><span class="t-long">전송</span><span class="t-short" aria-hidden="true">➤</span></button></div></footer>
    </section>`}
    ${weekboard.html(drawer === 'week')}
    ${panel.html(drawer === 'right')}</div>${demoModal()}${dash.modalHtml()}`;
}

/** 캘린더를 펼치거나 넘길 때는 다시 그려도 대화 스크롤을 그 자리에 둔다(평소에는 맨 아래로). */
const holdScroll = () => { keepTop = document.getElementById('m-chat')?.scrollTop ?? null; };

let selBound = false;
export function afterRender() {
  scrollDemo();
  dash.afterRender();
  if (!selBound) {                                       // 범위 지정 → [선택 영역 AI 요약] (my AI 화면일 때만)
    selBound = true;
    const onSel = () => { if (S.page === 'my' && !dm.isOpen()) mydocs.trackSelection(); else mydocs.hideSelBtn(); };
    document.addEventListener('mouseup', () => setTimeout(onSel, 0));
    document.addEventListener('keyup', e => { if (e.shiftKey || e.key === 'Shift') onSel(); });
    document.getElementById('page')?.addEventListener('scroll', () => mydocs.hideSelBtn(), true);
  }
  mydocs.hideSelBtn();
  if (!dm.isOpen()) mydocs.docs.bindDrop(document.querySelector('.msgr') || document.querySelector('.m-center'), true, focus => {
    globalThis.dispatchEvent(new Event('wh:render'));
    if (focus) setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
  });
  const c = document.getElementById('m-chat');
  if (c) c.scrollTop = keepTop ?? c.scrollHeight;
  keepTop = null;
  punch.mountMaps();
  stock.mountScan();
  const inp = document.getElementById('inp');
  input.autosize(inp);
  if (inp && !dm.isOpen()) input.paintGuide(inp.value);
  if (focusInput && inp) {
    focusInput = false;
    inp.focus();
    const n = caretAt == null ? inp.value.length : caretAt;
    caretAt = null;
    try { inp.setSelectionRange(n, n); } catch { /* 선택 불가 */ }
  }
}

/** my AI 의 처리(답 생성·출퇴근 위치 확인·휴가·연장·[실행] 등)는 모두 비동기: 누르는 즉시 화면을 돌려주고 뒤에서 진행한다.
 *  그동안 입력창·버튼은 자유롭게 쓸 수 있고(여러 요청 동시 진행 가능), 진행 상황은 말풍선으로 이어서 그려진다.
 *  같은 카드를 두 번 누르는 것은 카드 상태(card.state)가 막는다. 끝나면 오른쪽 정보(근태 상태 등)를 새로 받아 다시 그린다. */
let running = 0;
export const busyTasks = () => running;
function task(fn) {
  running++;
  globalThis.dispatchEvent(new CustomEvent('wh:busy', { detail: true }));
  Promise.resolve().then(fn)
    .catch(e => globalThis.dispatchEvent(new CustomEvent('wh:error', { detail: e })))
    .finally(async () => {
      running--;
      globalThis.dispatchEvent(new CustomEvent('wh:busy', { detail: false }));
      globalThis.dispatchEvent(new Event('wh:render'));          // 결과 말풍선을 먼저 그린다
      if (S.user) {
        await panel.load().catch(() => { });           // 오른쪽 정보는 이어서 채운다
        await weekboard.load(panel.state.day?.date).catch(() => { });
      }
      if (!running && pendingSync) await syncNow();
      globalThis.dispatchEvent(new Event('wh:render'));
    });
  return false;
}

/** AI 에 보내는 오늘 대화 이력(최근 10개). 슬래시로 시작한 말도 넣는다.
 *  빼면 '/연차 금요일' 다음의 '12월 18일'이 앞 질문을 잃는다.
 *  v4.96 입력 전인 일정·투두 등록 양식도 한 줄로 넣어 '3시로 바꿔'처럼 말로 고칠 수 있게 한다.
 *  v5.5b 실행 전인 일정 수정 카드도 한 줄(대상 id·날짜·시각·제목·회의실·함께할 사람)로 넣어, 이어진 말이 그 일정을 고치게 한다. */
function chatHistory() {
  return M.todayList().filter(m => (m.kind === 'text' && !m.demo && !m.streaming)
    || (m.kind === 'card' && m.card?.type === 'entry' && !['done', 'cancel', 'replaced'].includes(m.card.state))
    || (m.kind === 'card' && !m.demo && actions.historyText(m.card))).slice(-10)
    .map(m => (m.kind === 'card' ? { role: 'assistant', text: m.card.type === 'entry' ? entry.historyText(m.card) : actions.historyText(m.card), route: 'system' }
      : { role: m.who === 'me' ? 'user' : 'assistant', text: m.text, route: m.route }));
}
export async function act(a, el) {
  if (a.startsWith('dash-')) { dash.act(a, el); return 'keep'; }
  if (a.startsWith('op-') && orgpick.act(a, el)) return false;             // v5.5b 채팅 카드의 조직도 선택
  if (a === 'sel-sum') return task(() => mydocs.summarize());
  if (a === 'pwa-install') { toast(await pwa.install()); return false; }    // 안드로이드: 설치 창 / 아이폰: 홈 화면에 추가 안내
  if (a === 'mf-list') { await mydocs.openList(); return false; }
  if (a === 'mf-close') { mydocs.closeList(); return false; }
  if (a === 'mf-del') { await mydocs.removeMine(el.dataset.id); return false; }
  if (a.startsWith('fd-')) {
    const r = await mydocs.docs.act(a, el, null, null);
    if (r === 'keep') return 'keep';
    if (r === 'render') setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
    return false;
  }
  const dmDone = await dm.act(a, el);
  if (dmDone === 'render' || dmDone === 'reload') { drawer = null; return dmDone === 'reload'; }
  if (a === 'rec-open') {
    if (records.picking()) records.closePick();
    else records.toggle();
    return false;
  }
  if (a === 'rec-pick') { await records.openKind(el.dataset.kind); return false; }
  if (a === 'rec-shift') { await records.shift(Number(el.dataset.d)); return false; }
  if (a === 'rec-check') {
    if (records.toggleItem(el.dataset.id) === 'full') toast('한 번에 10건까지 올릴 수 있습니다.');
    return false;
  }
  if (a === 'rec-close') { records.closePick(); return false; }
  if (a === 'rec-apply') {
    const sheet = records.apply();
    if (!sheet) return toast('올릴 내역을 선택하세요.'), false;
    if (dm.isOpen()) dm.postSheet(sheet);
    else M.push({ who: 'me', kind: 'sheet', sheet, text: records.plain(sheet) });
    return false;
  }
  if (a === 'stk-do') { task(() => stock.act(el.dataset.mid, el.dataset.do, el.dataset.id)); return false; }
  if (a === 'chat-send') {
    if (dm.isOpen()) return false;
    const t = draft.trim();
    if (!t) return false;
    draft = ''; drawer = null; chipOpen = null;
    const history = chatHistory();
    M.me(t);
    return task(() => cmd.runText(t, history));
  } else if (a === 'chat-listpick') {                    // v5.7c 마지막 my AI 답의 번호 목록 줄을 누름 = '1번' 보내기
    if (dm.isOpen()) return false;
    const mid = el.closest('[id^="mb-"]')?.id.slice(3);
    const last = M.todayList().filter(m => m.who === 'bot' && m.kind === 'text' && !m.demo).pop();
    if (!mid || last?.id !== mid) { toast('마지막 my AI 답의 목록에서만 고를 수 있어요.'); return false; }
    const t = `${el.dataset.n}번`;
    const history = chatHistory();
    M.me(t);
    return task(() => cmd.runText(t, history));
  } else if (a === 'chat-search') {
    const src = M.find(el.dataset.mid);
    if (!src?.searchFor || src.searchOfferUsed) return false;
    src.searchOfferUsed = true;
    M.save();
    const history = chatHistory();
    return task(() => cmd.askSearch(src.searchFor, history));
  } else if (a === 'chat-chip') {
    drawer = null;
    if (el.dataset.menu) {
      const m = el.dataset.menu;
      const sameMore = m === 'more' && input.MORE_MENUS.includes(chipOpen);    // 더보기에서 연 하위 메뉴도 [더보기]로 닫는다
      chipOpen = chipOpen === m || sameMore ? null : m;
      return false;
    }
    chipOpen = null;
    if (el.dataset.stk === 'lookup') return task(() => stock.lookup());
    if (el.dataset.stk === 'in') { stock.openMove('in'); return false; }
    if (el.dataset.stk === 'out') { stock.openMove('out'); return false; }
    if (el.dataset.stk === 'reg') { stock.openReg(); return false; }
    if (el.dataset.pjt === 'lookup') return task(() => pjt.lookup());
    if (el.dataset.pjt === 'reg') { pjt.openReg(); return false; }
    if (el.dataset.pjt === 'run') return task(() => pjt.openRun());
    if (el.dataset.exp === 'add') { expense.armAdd(); return false; }
    if (el.dataset.exp === 'list') { expense.openList(); return false; }
    if (el.dataset.example) { cmd.examples(el.dataset.example); return false; }
    if (el.dataset.say) {
      const t = el.dataset.say.trim();
      if (!t) return false;
      const history = chatHistory();
      if (!el.dataset.quiet) M.me(t);                  // v5.2 머리말 [대시보드]는 '/대시보드' 말풍선을 남기지 않는다
      return task(() => cmd.runText(t, history));
    }
    if ('fill' in el.dataset) {
      draft = el.dataset.fill;
      caretAt = el.dataset.caret == null ? null : Number(el.dataset.caret);
      focusInput = true;
      return false;
    }
    if (el.dataset.send) { M.me(el.dataset.cmd); return task(() => cmd.run(el.dataset.cmd)); }
    else { draft = el.dataset.cmd; focusInput = true; return false; }
  } else if (a === 'chat-quick') { drawer = null; chipOpen = null; return task(() => cmd.quickRun(el.dataset.mid, el.dataset.cmd)); }
  else if (a === 'chat-pick') { draft = el.dataset.cmd + ' '; focusInput = true; return false; }
  else if (a === 'chat-cal') {
    const msg = M.find(el.dataset.mid);
    const p = msg?.datePick;
    if (!p) return false;
    let y = p.year, mo = p.month + Number(el.dataset.dir || 0);
    if (mo < 1) { mo = 12; y -= 1; }
    if (mo > 12) { mo = 1; y += 1; }
    const key = `${y}-${String(mo).padStart(2, '0')}`;
    const min = String(p.min || '').slice(0, 7), max = String(p.max || '').slice(0, 7);
    if ((min && key < min) || (max && key > max)) return false;
    p.year = y; p.month = mo;
    M.refresh(msg); M.save();
    return false;
  } else if (a === 'chat-day') {
    const t = (el.dataset.say || '').trim();
    if (!t) return false;
    drawer = null; chipOpen = null;
    const history = chatHistory();
    M.me(t);
    return task(() => cmd.runText(t, history));
  } else if (a === 'chat-ask') return task(() => punch.answer(el.dataset.mid, el.dataset.do === 'yes'));
  else if (a === 'chat-consent') return task(() => punch.consent(el.dataset.mid, el.dataset.do === 'yes'));
  else if (a === 'chat-miss') return task(() => punch.missAnswer(el.dataset.mid, el.dataset.do));
  else if (a === 'chat-fix') return task(() => punch.fixAnswer(el.dataset.mid, el.dataset.do));
  else if (a === 'chat-fixstart') return task(() => punch.fixStart(null, el.dataset.mid));
  else if (a === 'sum-map') { await punch.toggleMap(el.dataset.mid, el.dataset.which); return false; }
  else if (a === 'work-map') { cmd.toggleWorkMap(el.dataset.mid, el.dataset.i); return false; }
  else if (a === 'entry-do') { drawer = null; return task(() => entry.action(el.dataset.mid, el.dataset.do)); }
  else if (a === 'act-do') { drawer = null; return task(() => actions.act(el.dataset.mid, el.dataset.do)); }
  else if (a === 'act-pick') { actions.pick(el.dataset.mid, Number(el.dataset.i)); return false; }
  else if (a === 'chat-prop') { drawer = null; return task(() => cmd.proposalAction(el.dataset.mid, el.dataset.do)); }
  else if (a === 'chat-lvcancel') { drawer = null; return task(() => cmd.cancelLeave(el.dataset.mid)); }
  else if (a === 'chat-otcancel') { drawer = null; return task(() => cmd.cancelOt(el.dataset.mid)); }
  else if (a === 'exp-del') return task(() => expense.remove(el.dataset.mid, el.dataset.id));
  else if (a === 'exp-again') return task(() => expense.again(el.dataset.mid, el.dataset.do));
  else if (a === 'auto-cancel') { drawer = null; return task(() => auto.cancel(el.dataset.id, el.dataset.mid)); }
  else if (a === 'auto-push') return task(() => auto.togglePush(el.dataset.mid, el.dataset.do === 'on'));
  else if (a === 'exp-check') {
    if (M.find(el.dataset.mid)?.card?.live) expense.toggle(el.dataset.mid, Number(el.dataset.i));
    else toggleExp(el.dataset.mid, Number(el.dataset.i));
    return false;
  } else if (a === 'exp-ok') {
    if (M.find(el.dataset.mid)?.card?.live) expense.confirm(el.dataset.mid);
    else confirmExp(el.dataset.mid);
    return false;
  }
  else if (a === 'slip-act') { slipAct(el.dataset.mid, el.dataset.do); return false; }
  else if (a === 'demo-close') { closeDemo(); return false; }
  else if (a === 'demo-replay') { replayDemo(); return false; }
  else if (a === 'side-fold') {
    sideOpen = !sideOpen;
    try { localStorage.setItem(SIDE_KEY, sideOpen ? '1' : '0'); } catch { /* 저장 실패는 이번 화면만 */ }
    return false;
  } else if (a === 'wb-nav' || a === 'wb-toggle' || a === 'wb-day') {
    await weekboard.act(a, el);
    holdScroll();
    return false;
  } else if (a.startsWith('bm-')) {                    // 오늘 안내 카드의 한 달 캘린더
    const more = weekboard.monthAct(a, el);
    more?.then(() => {
      if (S.page !== 'my') return;
      holdScroll();
      globalThis.dispatchEvent(new Event('wh:render'));
      if (a === 'bm-toggle') requestAnimationFrame(() => document.getElementById('br-cal')?.scrollIntoView({ block: 'nearest' }));
    });
    holdScroll();
    return false;
  } else if (a === 'wb-full') { holdScroll(); drawer = 'week'; return false; }
  else if (a === 'chat-drawer') { drawer = el.dataset.side; return false; }
  else if (a === 'chat-close') { drawer = null; return false; }
  else if (a === 'chat-past') { showPast = !showPast; return false; }
  else if (a === 'chat-clear') { M.clear(); showPast = false; await cmd.greetToday(); return false; }
  else return false;
}

export function input_(el) {
  if (el.id === 'mf-q') { mydocs.filterList(el.value); return; }
  if (orgpick.input(el)) return 'rerender';                                // v5.5b 조직도 검색어
  if (mydocs.docs.input(el)) return;
  if (el.dataset.fx) { punch.fixInput(el.dataset.fx, el.dataset.f, el.value); return; }
  if (el.id !== 'inp') return;
  if (dm.isOpen()) { dm.setDraft(el.value); input.autosize(el); return; }
  draft = el.value;
  input.autosize(el);
  input.paintGuide(draft);
  const p = document.getElementById('m-pop'), h = input.popHtml(draft);
  if (p) { p.innerHTML = h; p.style.display = h ? 'block' : 'none'; }
}
export { input_ as input };

export function change(el) {
  if (el.id === 'fd-file') {
    const ok = mydocs.docs.pick(el.files?.[0]);
    el.value = '';
    if (ok) setTimeout(() => document.getElementById('fd-title')?.focus(), 30);
    return ok ? 'rerender' : undefined;
  }
  if (el?.id === 'dm-peer' && el.value) return dm.pick(el.value).then(() => 'rerender', e => { toast(e.message); return 'rerender'; });
  if (el.dataset.fx) { punch.fixInput(el.dataset.fx, el.dataset.f, el.value); return; }
  if (el.dataset.posMsg) {
    return punch.relocate(el.dataset.posMsg, el.value).then(() => 'rerender');
  }
}
