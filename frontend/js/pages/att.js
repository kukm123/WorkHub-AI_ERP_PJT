/**
 * 캘린더근태 탭(간단 버전)
 *  1) 캘린더: 1달 / 2주 보기 + 일정 기록, 간단 투두 — 외부 시스템 API 로 연결해 표시할 예정이라 프런트 전용(core/extApi.js 어댑터).
 *     내 근태 데이터(휴가·초과근무)는 같은 칸에 표시만 한다.
 *  2) 주간 근무시간(서버 계산), 3) 초과근무: 월 기준 신청·승인 현황, 4) my 경비: 월 기준 모아 두기와 체크 확정, 5) 연차·보상휴가 사용 내역: 분기 단위 페이지.
 * 출근·퇴근 기록은 GPS 때문에 모바일 my AI 대화창에서만 한다. 시각은 서버 시각만 쓴다.
 * 구현 시점: Phase 2~3 (캘린더·투두 화면: Phase 4)
 */
import { get, patch, post } from '../core/api.js';
import { DOW, addDays, dow, hh, hm, md, mondayOf } from '../core/dates.js';
import { chip, esc, leaveName, skel, val, won } from '../core/util.js';
import { toast } from '../core/toast.js';
import { calendar, extName, isLocal, todos } from '../core/extApi.js';
import { CLIENT_KINDS, KINDS, NO_ROOM, ROOMS, VIS, applyQuick, blankForm, checkForm, daySlices, roomClash } from './calForm.js';
import { sync } from '../core/clock.js';
import { S } from '../core/state.js';
import { loadBag as loadExp } from '../core/expenses.js';
import * as PV from '../core/payView.js';

const A = { day: null, week: null, mon: null, ot: [], lv: [], bal: null, clock: null,
  cal: { view: 'month', anchor: null, sel: null, events: [], who: '' }, calForm: null, todos: [], people: [], members: [], division: '', mention: null, todoQ: '', todoDue: '', todoTab: 'open', otMonth: null, q: null,
  exp: { items: [], months: {} } };

/** v4.82: my AI 가 '서버 조회 허용'을 안 켠 사람에게 답할 때 쓰는, 이 화면에 지금 불러와 있는 내 자료(남의 캘린더를 보는 중이면 일정 제외). */
export function loaded() {
  if (!A.day) return null;
  const mine = !A.cal.who;
  return {
    schedule: mine ? A.cal.events : null,
    todo: A.todos,
    week: (A.week?.rows || []).map(r => ({ date: r.day, in: r.t_in || '', out: r.t_out || '', work_min: r.net || 0, ot_min: r.ot || 0, late_min: r.late || 0 })),
    leave: (A.lv || []).map(l => ({ date: l.date, type: l.type === '보상휴가' || l.type === 'comp' ? '보상휴가' : '연차', hours: l.hours, status: l.status || '승인' })),
    leave_bal: A.bal ? { annual_left: A.bal.annual_left, comp_balance: A.bal.comp_balance } : null,
    ot: (A.ot || []).map(r => ({ date: r.date, time: `${r.from}~${r.to}`, status: r.status })),
  };
}

// ---------- 날짜 보조 ----------
const monthOf = d => d.slice(0, 7);
const firstOfMonth = d => d.slice(0, 7) + '-01';
const addMonths = (d, n) => { const [y, m] = d.slice(0, 7).split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}-01`; };
const lastOfMonth = d => addDays(addMonths(d, 1), -1);
const quarterOf = d => `${d.slice(0, 4)}-Q${Math.floor((+d.slice(5, 7) - 1) / 3) + 1}`;
const addQuarters = (q, n) => { const t = +q.slice(0, 4) * 4 + (+q.slice(6) - 1) + n; return `${Math.floor(t / 4)}-Q${t % 4 + 1}`; };
const quarterRange = q => { const y = q.slice(0, 4), s = (+q.slice(6) - 1) * 3 + 1; return [`${y}-${String(s).padStart(2, '0')}-01`, lastOfMonth(`${y}-${String(s + 2).padStart(2, '0')}-01`)]; };
const quarterName = q => `${q.slice(0, 4)}년 ${q.slice(6)}분기`;
/** 시 선택 + 분 00·30. value 는 'HH:MM' 또는 빈 문자열(optional 일 때 시 없음). */
function hmFields(id, label, value, optional = false) {
  const [hv, mv] = String(value || '').split(':');
  const hour = hv || '';
  const minute = mv === '30' ? '30' : '00';
  const hours = (optional ? `<option value=""${hour ? '' : ' selected'}>--</option>` : '')
    + Array.from({ length: 24 }, (_, n) => {
      const h = String(n).padStart(2, '0');
      return `<option value="${h}"${h === hour ? ' selected' : ''}>${h}</option>`;
    }).join('');
  return `<div><label class="lbl" for="${id}-h">${esc(label)}</label><span class="row" style="gap:.25rem;flex-wrap:nowrap"><select id="${id}-h" class="sel tabular" style="width:4.2rem" aria-label="${esc(label)} 시">${hours}</select><span aria-hidden="true">:</span><select id="${id}-m" class="sel tabular" style="width:4.2rem" aria-label="${esc(label)} 분"><option value="00"${minute === '00' ? ' selected' : ''}>00</option><option value="30"${minute === '30' ? ' selected' : ''}>30</option></select></span></div>`;
}
const hmVal = id => { const h = val(id + '-h'); return h ? `${h}:${val(id + '-m') === '30' ? '30' : '00'}` : ''; };

const sundayOf = s => addDays(s, -dow(s));
/** 캘린더에 그릴 날짜 범위: 1달 = 일~토 주 단위로 채운 달력, 2주 = 기준일이 속한 주(일요일 시작)부터 14일 */
function calRange() {
  const c = A.cal;
  if (c.view === 'month') { const s = sundayOf(firstOfMonth(c.anchor)), e = addDays(sundayOf(lastOfMonth(c.anchor)), 6); return [s, e]; }
  const s = sundayOf(c.anchor); return [s, addDays(s, 13)];
}

/** 다른 사람 일정 중 내가 볼 수 있는 것만. 개인은 숨기고, 내본부는 같은 본부, 특정인은 내 이름이 있을 때. */
function canSee(ev, owner) {
  const vis = ev.vis || '전사';
  if (vis === '개인' || vis === '개인(비공개)') return false;
  if (vis === '전사') return true;
  if (vis === '내본부') return !!A.division && !!owner && owner.division === A.division;
  if (vis === '특정인') {
    const me = S.user?.name || '';
    return !!me && `${ev.who || ''} ${ev.people || ''}`.includes(me);
  }
  return false;
}
const calOther = () => (A.members || []).find(m => m.id === A.cal.who) || null;

async function loadCal() {
  const uid = S.user.id, [s, e] = calRange();
  let who = A.cal.who || uid;
  let [events, mineTodos, people, dir] = await Promise.all([
    calendar.list(who, s, e), todos.list(uid), get('/todo/assignees'), get('/calendar/members'),
  ]);
  A.members = dir.members || [];
  A.division = dir.division || '';
  if (A.cal.who && !A.members.some(m => m.id === A.cal.who)) {
    A.cal.who = '';
    events = await calendar.list(uid, s, e);
  }
  const owner = calOther();
  A.cal.events = owner ? events.filter(ev => canSee(ev, owner)) : events;
  A.todos = mineTodos;
  A.people = people;
}

export async function load() {
  // 두 번째부터는(주·달력 기준일을 이미 앎) 모든 요청을 한 번에 보낸다(왕복 3번 → 1번, v4.52)
  const known = !!(A.mon && A.cal.anchor);
  const rest = () => Promise.all([get('/attendance/week?mon=' + A.mon), get('/ot-requests'), get('/leaves'), get('/leaves/balance'), loadCal(), loadExp(),
    get('/me/contracts').catch(() => null), get('/pay/summary').catch(() => null)]);       // v5.8 내 계약·급여(읽기만)
  const first = Promise.all([get('/attendance/day'), get('/dev/clock')]);
  const both = known ? Promise.all([first, rest()]) : null;
  const [day, clock] = known ? (await both)[0] : await first;
  A.day = day; A.clock = clock; sync(day.server_now);
  if (!A.mon) A.mon = mondayOf(day.date);
  if (!A.cal.anchor) { A.cal.anchor = day.date; A.cal.sel = day.date; }
  A.otMonth ||= monthOf(day.date); A.expMonth ||= monthOf(day.date); A.q ||= quarterOf(day.date);
  // loadCal()은 다섯 번째이고 반환값이 없다. 경비는 그 다음이다.
  const [week, ot, lv, bal, , exp, ct, paySum] = known ? (await both)[1] : await rest();
  Object.assign(A, { week, ot, lv, bal, exp, ct, paySum });
}

async function reloadPay() {
  [A.ct, A.paySum] = await Promise.all([get('/me/contracts'), get('/pay/summary')]);
}

/** v5.8 내 계약·급여: 계약 요약 + 오늘·이번 주·이번 달·올해(간편) · [자세히]·[계약서 보기]·[내용 확인](확인 카드) */
function payHtml() {
  return `<section class="pane pv-pane"><div class="pane-h"><div class="bold">내 계약·급여</div></div>${PV.simpleHtml(A.paySum, A.ct?.rows, { own: true })}</section>`;
}
if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('wh:contract', async () => {       // myAI 카드로 본인 확인한 뒤
    if (!A.day) return;
    try { await reloadPay(); globalThis.dispatchEvent(new Event('wh:render')); } catch { /* 다음 불러오기에서 */ }
  });
}

// ---------- 캘린더 ----------
const OT_CLS = { 대기: 'warn', 승인: 'ok', 반려: 'bad', 취소: '' };
function calHtml() {
  const c = A.cal, today = A.day.date, [s, e] = calRange(), days = [];
  for (let d = s; d <= e; d = addDays(d, 1)) days.push(d);
  const other = calOther();
  const evBy = {}; for (const x of c.events) (evBy[x.date] ||= []).push(x);
  const lvBy = {}; if (!other) for (const l of A.lv) (lvBy[l.date] ||= []).push(l);
  const otBy = {}; if (!other) for (const r of A.ot) (otBy[r.date] ||= []).push(r);
  const title = c.view === 'month' ? `${c.anchor.slice(0, 4)}년 ${+c.anchor.slice(5, 7)}월` : `${md(s)} ~ ${md(addDays(s, 13))}`;
  const cell = d => {
    const out = c.view === 'month' && monthOf(d) !== monthOf(c.anchor), wk = [0, 6].includes(dow(d));
    const items = [...(lvBy[d] || []).filter(l => l.status !== '반려' && l.status !== '취소').map(l => `<div class="cal-i lv">${esc(leaveName(l))}${l.status === '대기' ? '(대기)' : ''}</div>`),
      ...(otBy[d] || []).filter(r => r.status !== '반려').map(r => `<div class="cal-i ot">초과 ${esc(r.from)}${r.status === '대기' ? '(대기)' : ''}</div>`),
      ...(evBy[d] || []).map(x => `<div class="cal-i ev" title="${esc(x.title)}">${evMark(x) ? esc(evMark(x)) + ' ' : ''}${esc(x.title)}</div>`)];
    const shown = items.slice(0, c.view === 'month' ? 3 : 6), more = items.length - shown.length;
    return `<button class="cal-c ${out ? 'out' : ''} ${wk ? 'wk' : ''} ${d === today ? 'today' : ''} ${d === c.sel ? 'sel' : ''}" data-act="cal-sel" data-d="${d}" aria-label="${md(d)}" ${d === c.sel ? 'aria-current="date"' : ''}>
      <span class="cal-n">${+d.slice(8, 10)}</span>${shown.join('')}${more > 0 ? `<div class="cal-more">+${more}</div>` : ''}</button>`;
  };
  const sd = c.sel, sEv = (evBy[sd] || []), sLv = (lvBy[sd] || []).filter(l => l.status !== '반려' && l.status !== '취소'), sOt = otBy[sd] || [];
  return `<section class="pane" id="cal-pane"><div class="row mb cal-head">
      <div class="bold grow">캘린더 ${isLocal() ? '<span class="chip warn" title="다른 기기·관리자에게 보이지 않음(서버 연동 예정)">이 기기만 저장</span>' : `<span class="chip" title="${esc(extName())}">${esc(extName())}</span>`}</div>
      <select id="cal-who" class="sel cal-who" aria-label="조직원"><option value="">내 일정</option>${(A.members || []).map(m => `<option value="${esc(m.id)}"${m.id === c.who ? ' selected' : ''}>${esc(m.label)}</option>`).join('')}</select>
      <div class="cal-acts"><div class="seg" role="group" aria-label="보기"><button class="btn ${c.view === 'month' ? 'btn-p' : ''}" data-act="cal-view" data-v="month" data-skel="#cal-body" data-skel-kind="cal" aria-pressed="${c.view === 'month'}">1달</button><button class="btn ${c.view === '2w' ? 'btn-p' : ''}" data-act="cal-view" data-v="2w" data-skel="#cal-body" data-skel-kind="cal" aria-pressed="${c.view === '2w'}">2주</button></div>${other ? `<span class="chip">열람만</span>` : `<button class="btn btn-p" data-act="ev-open" data-modal="1">일정 추가</button>`}</div></div>
    ${other ? `<div class="small muted mb">${esc(other.label)}의 일정입니다. 추가와 삭제는 본인 일정에서만 됩니다.</div>` : ''}
    <div class="row mb"><button class="btn" data-act="cal-nav" data-d="-1" data-skel="#cal-body" data-skel-kind="cal" aria-label="이전">‹</button><b class="grow" style="text-align:center" id="cal-title">${title}</b><button class="btn" data-act="cal-nav" data-d="1" data-skel="#cal-body" data-skel-kind="cal" aria-label="다음">›</button><button class="btn" data-act="cal-today" data-skel="#cal-body" data-skel-kind="cal">오늘</button></div>
    <div id="cal-body"><div class="cal-h">${['일', '월', '화', '수', '목', '금', '토'].map((x, i) => `<div class="${i === 0 || i === 6 ? 'wk' : ''}">${x}</div>`).join('')}</div>
    <div class="cal-g ${c.view === 'month' ? '' : 'two'}">${days.map(cell).join('')}</div></div>
    <div class="cal-legend small muted mt"><span class="cal-i lv">휴가</span> <span class="cal-i ot">초과근무</span> <span class="cal-i ev">일정</span></div>
    <div class="mt"><div class="bold small mb">${md(sd)} 일정</div>
     ${sLv.map(l => `<div class="small">${chip('휴가', 'ok')} ${esc(leaveName(l))}</div>`).join('')}${sOt.map(r => `<div class="small">${chip('초과근무 ' + r.status, OT_CLS[r.status])} ${esc(r.from)}~${esc(r.to)} ${esc(r.reason)}</div>`).join('')}
     ${sEv.map(x => `<div class="row small" style="justify-content:space-between;gap:.4rem"><span><b class="tabular">${esc(evWhen(x))}</b> ${esc(x.title)}${evMeta(x) ? ` <span class="muted">· ${esc(evMeta(x))}</span>` : ''}</span>${other ? '' : `<button class="btn" data-act="ev-del" data-id="${x.id}" aria-label="일정 삭제">삭제</button>`}</div>`).join('') || (sLv.length || sOt.length ? '' : '<div class="small muted">등록된 일정이 없습니다.</div>')}
     </div></section>`;
}

const evMark = x => (x.spanAll || x.allDay) ? '종일' : (x.time && x.time !== '00:00' ? x.time : '');
function evWhen(x) {
  const from = x.spanFrom || x.date, to = x.spanTo || x.date;
  if (x.spanAll || x.allDay) return from === to ? '종일' : `${md(from)} ~ ${md(to)} 종일`;
  if (from !== to) return `${md(from)} ${x.spanStart || x.time || ''} ~ ${md(to)} ${x.spanEnd || ''}`.replace(/\s+/g, ' ').trim();
  if (x.time && x.end && x.end !== '24:00') return `${x.time}~${x.end}`;
  return x.time || '';
}
const evMeta = x => [x.scope, x.kind, x.room, x.client].filter(Boolean).join(' · ');

function readCalForm() {
  const f = A.calForm;
  if (!f || !document.getElementById('cf-title')) return f;
  f.title = val('cf-title');
  f.scope = val('cf-scope') || f.scope;
  f.kind = val('cf-kind') || f.kind;
  f.client = val('cf-client');
  f.gcal = !!document.getElementById('cf-gcal')?.checked;
  f.room = document.getElementById('cf-room') ? val('cf-room') : '';
  f.vis = val('cf-vis') || '전사';
  f.who = document.getElementById('cf-who') ? val('cf-who') : '';
  f.people = val('cf-people');
  f.detail = val('cf-detail');
  f.start = val('cf-start') || f.start;
  f.end = val('cf-end') || f.end;
  f.allDay = !!document.getElementById('cf-all')?.checked;
  if (!f.allDay && document.getElementById('cf-s-h')) { f.startTime = hmVal('cf-s'); f.endTime = hmVal('cf-e'); }
  if (NO_ROOM.has(f.kind)) f.room = '';
  return f;
}

function calSheet() {
  const f = A.calForm;
  if (!f) return '';
  const kinds = KINDS[f.scope] || KINDS['내부'];
  const kind = kinds.includes(f.kind) ? f.kind : kinds[0];
  const opt = (list, cur) => list.map(x => `<option value="${esc(x)}"${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join('');
  const needClient = CLIENT_KINDS.has(kind);
  const room = NO_ROOM.has(kind) ? '' : `<div><label class="lbl" for="cf-room">회의실</label><select id="cf-room" class="sel" style="width:100%"><option value="">선택 안 함</option>${opt(ROOMS, f.room)}</select><div class="small muted">같은 시간에는 한 곳만 예약됩니다.</div></div>`;
  const who = f.vis === '특정인' ? `<div><label class="lbl" for="cf-who">특정인</label><input id="cf-who" class="fld" maxlength="80" value="${esc(f.who)}" placeholder="이름"></div>` : '';
  return `<div class="sheet-back" data-act="ev-close" aria-hidden="true"></div>
   <aside class="sheet" role="dialog" aria-modal="true" aria-label="일정 추가">
    <div class="sheet-head"><b class="grow">일정 추가</b><button class="btn" data-act="ev-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="sheet-body">
     <div class="row mb" style="flex-wrap:wrap">${[['am', '오전'], ['pm', '오후'], ['day', '종일'], ['two', '2일 등록'], ['today', '오늘'], ['tom', '내일'], ['week', '이번주']].map(([k, n]) => `<button class="btn" type="button" data-act="ev-quick" data-q="${k}" data-modal="1">${n}</button>`).join('')}</div>
     <div class="grid2 mb">
      <div><label class="lbl" for="cf-start">시작일</label><input id="cf-start" type="date" class="fld" value="${esc(f.start)}"></div>
      <div><label class="lbl" for="cf-end">종료일</label><input id="cf-end" type="date" class="fld" value="${esc(f.end)}"></div>
     </div>
     <label class="row small mb" style="gap:.4rem"><input id="cf-all" type="checkbox" ${f.allDay ? 'checked' : ''}>종일</label>
     ${f.allDay ? '<div class="small muted mb">종일 일정입니다. 연속 10일까지이며, 삭제는 그 기간 전체에 적용됩니다.</div>' : `<div class="row mb" style="flex-wrap:wrap">${hmFields('cf-s', '시작 시각', f.startTime)}${hmFields('cf-e', '종료 시각', f.endTime)}</div><div class="small muted mb">분은 00분 또는 30분입니다. 연속 10일까지이며, 삭제는 그 기간 전체에 적용됩니다.</div>`}
     <div class="mb"><label class="lbl" for="cf-title">제목</label><input id="cf-title" class="fld" maxlength="80" value="${esc(f.title)}" placeholder="예: 주간회의" data-enter="ev-save"></div>
     <div class="grid2 mb">
      <div><label class="lbl" for="cf-scope">구분</label><select id="cf-scope" class="sel" style="width:100%">${opt(['내부', '외부'], f.scope)}</select></div>
      <div><label class="lbl" for="cf-kind">일정 종류</label><select id="cf-kind" class="sel" style="width:100%">${opt(kinds, kind)}</select></div>
     </div>
     <div class="grid2 mb">
      <div><label class="lbl" for="cf-client">거래처${needClient ? '' : ' (선택)'}</label><input id="cf-client" class="fld" maxlength="80" value="${esc(f.client)}" placeholder="${needClient ? '거래처 명칭' : '필요하면 입력'}">${needClient ? '<div class="small muted">거래처 미팅, 점검, 상주근무에 입력합니다.</div>' : ''}</div>
      <div><label class="lbl" for="cf-gcal">G캘린더 (선택)</label><label class="row small" style="gap:.4rem;margin-top:.35rem"><input id="cf-gcal" type="checkbox" ${f.gcal ? 'checked' : ''}>G캘린더에 표시</label><div class="small muted">표시 여부만 저장합니다.</div></div>
     </div>
     <div class="grid2 mb">${room}<div><label class="lbl" for="cf-vis">공개 범위</label><select id="cf-vis" class="sel" style="width:100%">${opt(VIS, f.vis || '전사')}</select></div></div>
     ${who}
     <div class="mb"><label class="lbl" for="cf-people">추가 인원 (선택)</label><input id="cf-people" class="fld" maxlength="80" value="${esc(f.people)}" placeholder="예: 개발1팀"></div>
     <div><label class="lbl" for="cf-detail">상세 (선택)</label><textarea id="cf-detail" class="fld" maxlength="500" rows="3" placeholder="메모">${esc(f.detail)}</textarea></div>
    </div>
    <div class="sheet-foot"><button class="btn btn-p" data-act="ev-save" data-modal="1">추가</button><button class="btn" data-act="ev-close">취소</button></div></aside>`;
}

/** 완료일을 날짜로. ISO 는 그대로, 시연 문구는 오늘이 속한 주(월요일 시작) 기준. */
function dueIso(due, today) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(due || '')) return due;
  const mon = today ? mondayOf(today) : '';
  if (due === '이번 주 금요일' && mon) return addDays(mon, 4);
  if (due === '다음 주 월요일' && mon) return addDays(mon, 7);
  return '';
}
/** 완료일 뱃지 문구. ISO 는 12/04금. */
function dueBadge(due, today) {
  const iso = dueIso(due, today);
  if (!iso) return due ? `(${due})` : '';
  return `(${iso.slice(5, 7)}/${iso.slice(8, 10)}${DOW[dow(iso)]})`;
}
/** 투두가 속한 달. 완료일이 있으면 그 달, 없으면 기록일, 둘 다 없으면 오늘. */
function todoWhen(t) {
  return dueIso(t.due, A.day?.date) || (/^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : (A.day?.date || ''));
}
function inTodoMonth(t) {
  const iso = todoWhen(t);
  const anchor = A.cal.anchor || A.day?.date || iso;
  return !!iso && monthOf(iso) === monthOf(anchor);
}
function mentionPop() {
  const raw = A.todoQ || '', at = raw.lastIndexOf('@');
  if (at < 0) return '';
  const q = raw.slice(at + 1).trim();
  const list = (A.people || []).filter(p => !q || p.label.includes(q) || p.name.includes(q));
  const body = list.length
    ? list.map(p => `<button type="button" data-act="todo-who" data-id="${esc(p.id)}" data-modal="1">${esc(p.label)}</button>`).join('')
    : '<div class="small muted" style="padding:.45rem .8rem">지시할 수 있는 대상이 없습니다.</div>';
  return `<div class="m-pop" id="td-pop" style="top:auto;bottom:100%;left:0;right:0;margin-bottom:.25rem">${body}</div>`;
}
function todoHtml() {
  const ext = isLocal() ? '외부 연동 예정(시연)' : esc(extName());
  const today = A.day?.date;
  const doneTab = A.todoTab === 'done';
  const anchor = A.cal.anchor || today;
  const monthLabel = anchor ? `${anchor.slice(0, 4)}년 ${+anchor.slice(5, 7)}월` : '';
  const row = (t, canDel) => {
    const who = t.kind === 'assigned' ? t.from : t.toName;
    const marks = [who ? chip(`(${who})`) : '', dueBadge(t.due, today) ? chip(dueBadge(t.due, today)) : ''].filter(Boolean).join(' ');
    return `<div class="row small" style="justify-content:space-between;gap:.35rem"><label class="row" style="gap:.4rem"><input type="checkbox" data-act="todo-toggle" data-id="${t.id}" ${t.done ? 'checked' : ''} aria-label="${t.done ? '진행으로' : '완료'}"><span>${esc(t.title)} ${marks}</span></label>${canDel ? `<button class="btn" data-act="todo-del" data-id="${t.id}" aria-label="삭제">삭제</button>` : ''}</div>`;
  };
  const grp = (list, canDel, empty) => list.map(t => row(t, canDel)).join('') || `<div class="small muted">${empty}</div>`;
  const monthTodos = A.todos.filter(inTodoMonth);
  const visible = monthTodos.filter(t => !!t.done === doneTab);
  const asg = visible.filter(t => t.kind === 'assigned'), mine = visible.filter(t => t.kind !== 'assigned');
  const emptyAsg = doneTab ? '이달에 완료한 지시 투두가 없습니다.' : '이달에 진행 중인 지시 투두가 없습니다.';
  const emptyMine = doneTab ? '이달에 완료한 기록이 없습니다.' : '이달에 진행 중인 기록이 없습니다.';
  const who = A.mention ? `<div class="small mb">지시 ${chip('(' + A.mention.label + ')')} <button class="btn" type="button" data-act="todo-clear-who" data-modal="1">지우기</button></div>` : '';
  const dueShown = A.todoDue || A.cal.sel || today || '';
  return `<div class="todo-slot"><section class="pane todo-pane"><div class="row mb">
      <div class="bold">투두 ${isLocal() ? '<span class="small" style="color:var(--warn);font-weight:400">· 이 기기에만 저장</span>' : ''}</div>
      <div class="seg" role="group" aria-label="진행과 완료"><button class="btn ${doneTab ? '' : 'btn-p'}" data-act="todo-tab" data-v="open" aria-pressed="${!doneTab}">진행</button><button class="btn ${doneTab ? 'btn-p' : ''}" data-act="todo-tab" data-v="done" aria-pressed="${doneTab}">완료</button></div>
      <b class="small" id="td-month" style="margin-left:auto">${monthLabel}</b></div>
    <div class="muted small mb">${ext}</div>
    <div class="todo-body">
    <div class="bold small mb" id="td-assigned-h">지시받은 투두 <span class="chip">${asg.length}개${doneTab ? '' : ' 남음'}</span></div>
    <div class="col mb" id="td-assigned">${grp(asg, false, emptyAsg)}</div>
    <div class="bold small mb mt" id="td-mine-h">내가 기록하는 투두 <span class="chip">${mine.length}개${doneTab ? '' : ' 남음'}</span></div>
    <div class="col" id="td-mine">${grp(mine, true, emptyMine)}</div>
    </div>
    <div class="todo-compose">${who}
    <div class="row" style="align-items:flex-end">
      <div class="grow" style="position:relative"><label class="lbl" for="td-n">할 일</label><input id="td-n" class="fld" maxlength="80" value="${esc(A.todoQ || '')}" placeholder="할 일. @ 로 지시 대상을 고릅니다" data-enter="todo-add" aria-label="내 투두 입력">${mentionPop()}</div>
      <div><label class="lbl" for="td-due">완료일</label><input id="td-due" type="date" class="fld" value="${esc(dueShown)}"></div>
      <button class="btn btn-p" data-act="todo-add">추가</button></div></div></section></div>`;
}

// ---------- 주간 근무시간 ----------
/** 자율 근무: 출근한 날마다 (퇴근 − 출근 − 휴게)를 더한 주간 합계를 주간 근무시간(휴일·휴가 반영 소정)과 비교. */
function freeCmp(w) {
  const days = w.rows.filter(r => r.net > 0).length, diff = w.worked - w.sched;
  const st = diff >= 0 ? `<span class="chip ok">충족${diff > 0 ? ' +' + hh(diff) : ''}</span>` : `<span class="chip warn">부족 ${hh(-diff)}</span>`;
  return `<div class="pane sunken small mb">자율 근무 · 출근 ${days}일의 (퇴근 − 출근 − 휴게) 합계 <b>${hh(w.worked)}</b> / 주간 근무시간 <b>${hh(w.sched)}</b> ${st}</div>`;
}

function weekHtml() {
  const w = A.week, pct = Math.min(100, Math.round(w.worked / w.threshold_min * 100));
  const lab = r => {
    const p = [];
    if (r.leave) p.push(r.leave_half === 'am' ? '오전반차' : r.leave_half === 'pm' ? '오후반차' : '휴가');
    if (r.field && w.regime_type === 'field') p.push('외근 인정');      // v4.95 1일분 자동 인정은 외근직만
    else if (r.field) { p.push('외근'); if (r.open) p.push('미퇴근'); else if (r.net) p.push('근무'); } else if (r.hol) p.push(r.net ? '휴일근무' : '휴일'); else if (r.open) p.push('미퇴근'); else if (r.net) p.push('근무');
    if (r.late) p.push(`지각 ${r.late}분`);
    if (r.early) p.push(`조퇴 ${r.early}분`);
    return p.join(' · ') || '-';
  };
  const lateTxt = (w.regime_type === 'fixed' || w.regime_type === 'flex') ? (w.late_days || w.early_days ? ` · 지각 ${w.late_days}회(${w.late_min}분) · 조퇴 ${w.early_days}회(${w.early_min}분)` : ' · 지각·조퇴 없음') : '';
  const clock = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}${m >= 1440 ? '(+1)' : ''}`;
  const span = r => (r.t_in == null ? '-' : `${clock(r.t_in)}-${r.t_out != null ? clock(r.t_out) : (r.open ? '근무 중' : '')}`);
  const rows = w.rows.map(r => `<tr><td>${md(r.day)}</td><td class="tabular nw">${span(r)}</td><td class="tabular">${r.net ? hh(r.net) : '-'}</td><td class="tabular">${r.ot ? hh(r.ot) : '-'}</td><td>${lab(r)}</td></tr>`).join('');
  const otTxt = w.ot_min
    ? `초과 ${hh(w.ot_min)} (1.5배 ${hh(w.m15)} · 2배 ${hh(w.m20)}) → ${w.mode === 'comp' ? '보상휴가 적립 ' + w.wh.toFixed(2) + '시간' : '연장수당 ' + won(w.amount)} · ${w.closed ? '마감됨' : '미마감(예상)'}`
    : '초과근무 없음';
  return `<section class="pane"><div class="pane-h"><div class="bold">주간 근무시간 (${md(A.mon)} ~ ${md(addDays(A.mon, 6))})</div><span class="pane-nav"><button class="btn" data-act="wk" data-d="-1">이전 주</button><button class="btn" data-act="wk" data-d="1">다음 주</button></span></div>
    <div class="small tabular mb">실근무 <b>${hh(w.worked)}</b> / 소정 ${hh(w.sched)} · 초과 기준 ${hh(w.threshold_min)}${lateTxt}</div>
    ${w.regime_type === 'free' ? freeCmp(w) : ''}
    <div class="track mb"><div class="fill ${w.ot_min ? 'warn' : ''}" style="width:${pct}%"></div></div>
    <table class="dtbl"><thead><tr><th>날짜</th><th>출근-퇴근</th><th>근무</th><th>초과</th><th>판정</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="small bold mt">${otTxt}</div></section>`;
}

// ---------- my 경비(월 기준, 서버 컬렉션) ----------
const wonTxt = n => Number(n || 0).toLocaleString('ko-KR') + '원';

function expHtml() {
  const m = A.expMonth, bag = A.exp || { items: [], months: {} }, months = bag.months || {};
  const list = (bag.items || []).filter(it => monthOf(it.date) === m).sort((a, b) => (a.date < b.date ? -1 : 1));
  const total = list.reduce((s, it) => s + it.amt, 0);
  const picked = list.filter(it => it.on);
  const pickedSum = picked.reduce((s, it) => s + it.amt, 0);
  const who = `${S.user?.name || ''}${S.user?.hr?.rank ? ' ' + S.user.hr.rank : ''}`;
  const rows = list.map(it => `<tr><td class="nw">${md(it.date)}</td><td>${esc(it.label)}</td><td class="tabular nw">${wonTxt(it.amt)}</td><td class="nw">${it.receipt ? esc(it.receipt) : '<span class="muted">없음</span>'}</td><td><input type="checkbox" data-act="exp-check" data-id="${it.id}" ${it.on ? 'checked' : ''} aria-label="${esc(it.label)} 체크"></td></tr>`).join('')
    || '<tr><td colspan="5" class="muted">이 달 모아 둔 내역이 없습니다.</td></tr>';
  const docRows = picked.map((it, i) => `<tr><td>${i + 1}</td><td>${md(it.date)}</td><td>${esc(it.label)}</td><td class="num tabular">${wonTxt(it.amt)}</td></tr>`).join('');
  const doc = months[m] ? `<div class="exp-doc"><div class="exp-doc-k">EXPENSE STATEMENT</div><h3>이달의 경비 내역서</h3><div class="exp-doc-meta">${m.slice(0, 4)}년 ${+m.slice(5)}월${who ? ' · ' + esc(who) : ''}</div>
      ${picked.length ? `<table class="exp-doc-tbl"><thead><tr><th>번호</th><th>일자</th><th>내용</th><th class="num">금액</th></tr></thead><tbody>${docRows}</tbody></table>` : '<div class="small">체크된 내역이 없습니다.</div>'}
      <div class="exp-doc-sum"><span>체크 ${picked.length}건</span><b class="tabular">${wonTxt(pickedSum)}</b></div>
      <div class="exp-doc-foot">위 내역을 이달 경비로 확정합니다. 체크를 바꾸면 이 내역서가 수정됩니다.</div></div>` : '';
  return `<section class="pane"><div class="pane-h"><div class="bold">my 경비 <span class="muted small">(월 기준)</span></div>
      <span class="pane-nav"><button class="btn" data-act="expm" data-d="-1" aria-label="이전 달">‹</button><b>${+m.slice(5)}월 ${m.slice(0, 4)}</b><button class="btn" data-act="expm" data-d="1" aria-label="다음 달">›</button></span></div>
    <div class="small muted mb">결재 문자를 올리면 1일부터 말일까지 모아 둡니다. 영수증 증빙은 선택입니다. 말일에 리스트를 보거나 이 칸에서 바로 불러 확인하고, 체크한 건만 경비 내역이 됩니다.</div>
    <table class="dtbl"><thead><tr><th>날짜</th><th>내용</th><th>금액</th><th>증빙</th><th>체크</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="small tabular mt">총 ${list.length}건의 금액 ${wonTxt(total)} 입니다.</div>
    <div class="small tabular mb">체크된 ${picked.length}건의 금액은 ${wonTxt(pickedSum)} 입니다.</div>
    ${months[m] ? '<div class="small">체크된 건을 경비 내역으로 확정했습니다. 체크를 바꾸면 이 내역이 수정됩니다.</div>' : `<div class="row mt"><button class="btn btn-p" data-act="exp-ok">경비 내역으로 확정</button></div>`}
    ${doc}
    <div class="pane-form mt"><div><label class="lbl" for="xp-d">날짜</label><input id="xp-d" type="date" class="fld" value="${A.day.date}"></div>
     <div><label class="lbl" for="xp-n">내용</label><input id="xp-n" class="fld" maxlength="80" placeholder="가맹점·내용" data-enter="exp-add"></div>
     <div><label class="lbl" for="xp-a">금액</label><input id="xp-a" class="fld" inputmode="numeric" placeholder="3990" data-enter="exp-add"></div>
     <div><label class="lbl" for="xp-r">증빙(선택)</label><input id="xp-r" class="fld" maxlength="40" placeholder="없으면 비움"></div>
     <button class="btn btn-p" data-act="exp-add">담기</button></div></section>`;
}

// ---------- 초과근무(월 기준) ----------
function otHtml() {
  const m = A.otMonth, list = A.ot.filter(r => monthOf(r.date) === m).sort((a, b) => (a.date < b.date ? -1 : 1));
  const cnt = s => list.filter(r => r.status === s).length;
  const rows = list.map(r => `<tr><td class="nw">${md(r.date)}</td><td class="tabular">${esc(r.from)}~${esc(r.to)}</td><td>${esc(r.reason)}</td><td>${chip(r.status, OT_CLS[r.status])}${r.decided_by ? `<div class="small muted">${esc(r.decided_by)}</div>` : ''}${r.can_cancel ? ` <button class="btn tiny" data-act="ot-cancel" data-id="${r.id}" data-confirm="${md(r.date)} ${esc(r.from)}~${esc(r.to)} 연장 신청을 취소할까요?">취소</button>` : ''}</td></tr>`).join('')
    || '<tr><td colspan="4" class="muted">이 달 신청 내역이 없습니다.</td></tr>';
  return `<section class="pane"><div class="pane-h"><div class="bold">초과근무 신청·승인 <span class="muted small">(월 기준)</span></div>
      <span class="pane-nav"><button class="btn" data-act="otm" data-d="-1" aria-label="이전 달">‹</button><b>${+m.slice(5)}월 ${m.slice(0, 4)}</b><button class="btn" data-act="otm" data-d="1" aria-label="다음 달">›</button></span></div>
    <div class="small mb">신청 ${list.length}건 · ${chip('대기 ' + cnt('대기'), 'warn')} ${chip('승인 ' + cnt('승인'), 'ok')} ${chip('반려 ' + cnt('반려'), 'bad')} <span class="muted">외근일은 승인된 시간만 초과로 인정됩니다.</span></div>
    <table class="dtbl"><thead><tr><th>날짜</th><th>시간</th><th>사유</th><th>상태</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="pane-form mt"><div><label class="lbl" for="ot-d">날짜</label><input id="ot-d" type="date" class="fld" value="${A.day.date}"></div>
     ${hmFields('ot-f', '시작', '18:00')}
     ${hmFields('ot-t', '종료', '20:00')}
     <div><label class="lbl" for="ot-r">사유</label><input id="ot-r" class="fld" data-enter="ot-add" placeholder="사유"></div>
     <button class="btn btn-p" data-act="ot-add">신청</button></div></section>`;
}

// ---------- 휴가·보상휴가 사용 내역(분기) ----------
const nextWorkday = s => { let x = addDays(s, 1); while ([0, 6].includes(dow(x))) x = addDays(x, 1); return x; };
function leaveHtml() {
  const b = A.bal, [qs, qe] = quarterRange(A.q), list = A.lv.filter(l => l.date >= qs && l.date <= qe).sort((x, y) => (x.date < y.date ? -1 : 1));
  const fr = l => l.frac ?? (l.hours >= 8 ? 1 : 0.5);
  const sum = t => list.filter(l => l.type === t && !['반려', '취소'].includes(l.status)).reduce((a, l) => a + (t === '연차' ? fr(l) : l.hours), 0);
  const rows = list.map(l => {
    const stt = l.status || '승인';
    const cx = l.can_cancel ? ` <button class="btn tiny" data-act="leave-cancel" data-id="${esc(l.id)}" data-confirm="${esc(l.summary || md(l.date) + ' ' + leaveName(l))} 신청을 취소할까요?${l.group_days > 1 ? ' (같이 신청한 날 모두)' : ''}${stt === '승인' ? ' 승인된 휴가는 잔여가 돌아옵니다.' : ''}">취소</button>` : '';
    return `<tr><td class="nw">${md(l.date)}</td><td>${chip(l.type, l.type === '연차' ? '' : 'ok')}</td><td>${esc(leaveName(l))}${l.group_days > 1 ? ` <span class="small muted">(${l.group_days}일 신청)</span>` : ''}</td><td class="tabular">${l.hours}h</td><td class="nw">${chip(stt, stt === '승인' ? 'ok' : stt === '반려' ? 'bad' : stt === '취소' ? '' : 'warn')}${cx}</td></tr>`;
  }).join('')
    || '<tr><td colspan="5" class="muted">이 분기 사용 내역이 없습니다.</td></tr>';
  const dh = b.day_hours || 8, hf = x => (Math.round(x * 100) / 100).toString();
  const alots = b.annual_lots.map(l => `<tr><td class="nw">${l.date}</td><td>${esc(l.label)}</td><td>${l.days}일</td><td>${l.used}일</td><td>${l.left}일</td><td class="nw">${l.expire}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">부여 내역이 없습니다.</td></tr>';
  const clots = b.lots.map(l => `<tr><td class="nw">${l.date}</td><td>${l.hours}h</td><td>${l.used}h</td><td>${l.left}h</td><td class="nw">${l.expire}</td><td>${l.dead ? chip('소멸', 'bad') : chip('사용 가능', 'ok')}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">적립 내역이 없습니다.</td></tr>';
  return `<section class="pane scroll att-leave"><div class="pane-h"><div class="bold">연차 · 보상휴가 사용 내역</div>
      <span class="pane-nav"><button class="btn" data-act="lvq" data-d="-1" aria-label="이전 분기">‹ 이전 분기</button><b id="lv-q">${quarterName(A.q)}</b><button class="btn" data-act="lvq" data-d="1" aria-label="다음 분기">다음 분기 ›</button></span></div>
    <div class="small mb">연차 잔여 <b>${b.annual_left.toFixed(2)}일</b>${b.annual_debt ? ' ' + chip('선사용 ' + b.annual_debt + '일', 'warn') : ''} · 보상휴가 잔여 <b>${b.comp_balance.toFixed(2)}시간</b>
      <span class="muted"> · 이 분기 사용: 연차 ${sum('연차').toFixed(1)}일, 보상휴가 ${sum('보상휴가').toFixed(1)}시간</span></div>
    <table class="dtbl"><thead><tr><th>사용일</th><th>구분</th><th>내용</th><th>시간</th><th>상태</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="small muted mt">휴가를 신청하면 승인 대기입니다. 관리자가 승인하면 잔여에서 차감되고, 승인·반려는 my AI 로 알려 드립니다. 1일 = ${hf(dh)}h(근로제도 기준), 반차 = ${hf(dh / 2)}h. 보상휴가는 30분 단위로도 쓸 수 있습니다.</div>
    <div class="pane-form mt"><div><label class="lbl" for="lv-d">시작일</label><input id="lv-d" type="date" class="fld" value="${nextWorkday(A.day.date)}"></div>
     <div><label class="lbl" for="lv-e">끝일 <span class="muted">(여러 날)</span></label><input id="lv-e" type="date" class="fld" value=""></div>
     <div><label class="lbl" for="lv-k">사용 구분</label><select id="lv-k" class="sel"><option>연차</option><option>보상휴가</option></select></div>
     <div><label class="lbl" for="lv-h">첫날</label><select id="lv-h" class="sel"><option value="day">종일(${hf(dh)}h)</option><option value="am">오전반차(${hf(dh / 2)}h)</option><option value="pm">오후반차(${hf(dh / 2)}h)</option><option value="hours">시간 단위(보상휴가)</option></select></div>
     <div><label class="lbl" for="lv-eh">끝날</label><select id="lv-eh" class="sel"><option value="day">종일</option><option value="am">오전반차</option></select></div>
     <div><label class="lbl" for="lv-n">시간 <span class="muted">(30분 단위)</span></label><input id="lv-n" type="number" class="fld" min="0.5" step="0.5" max="${hf(dh - 0.5)}" value="1" style="width:6rem"></div>
     <div><label class="lbl" for="lv-p">시간 위치</label><select id="lv-p" class="sel"><option value="end">일찍 퇴근</option><option value="start">출근 늦춤</option></select></div>
     <button class="btn btn-p" data-act="leave-add">휴가 등록</button></div>
    <details class="mt"><summary class="small bold" style="cursor:pointer">부여·적립·소멸 내역 보기</summary>
     <div class="small muted mt mb">연차는 입사일(또는 회계연도) 기준으로 자동 부여되고, 부여 후 ${b.annual_rules.carryYears}년간 오래된 것부터 씁니다. 입사 1년 미만은 월차입니다.</div>
     <table class="dtbl"><thead><tr><th>부여일</th><th>구분</th><th>부여</th><th>사용</th><th>잔여</th><th>소멸일</th></tr></thead><tbody>${alots}</tbody></table>
     <div class="bold small mt mb">보상휴가 (선입선출, 발생 후 ${b.expire_months}개월차부터 소멸)</div>
     <table class="dtbl"><thead><tr><th>적립일</th><th>적립</th><th>사용</th><th>잔여</th><th>소멸일</th><th></th></tr></thead><tbody>${clots}</tbody></table></details></section>`;
}

const TYPE = { fixed: '일반', flex: '시차', field: '외근', free: '자율' };
const rgDesc = r => `${TYPE[r.type]} · 주 ${r.target}시간` + (r.type === 'fixed' || r.type === 'flex' ? `, ${r.start}~${r.end}, 휴게 ${r.brk}분 자동 차감, 지각·조퇴 판정`
  : r.type === 'field' ? `, GPS 인정 시간대 ${r.start}~${r.end} 안에 기록이 1회라도 있으면 1일 ${(r.target / 5).toFixed(1)}시간 인정` : `, 휴게 ${r.brk}분 차감, 시간·위치 자유`);

/** v5.6f·v5.6g 업무 탭 안의 탭(휴대폰·PC 모두): 일정투두(캘린더·투두) · 근태(요약·주간·초과근무·휴가) · 경비 */
const SECS = [['cal', '일정투두'], ['att', '근태'], ['exp', '경비']];
let sec = 'cal';
export const setSec = k => { if (SECS.some(x => x[0] === k)) sec = k; };
const secOf = (k, h) => h.replace('<section class="pane', `<section data-sec="${k}" class="pane`);

export function html() {
  const d = A.day;
  if (!d) return `<div class="wrap">${skel(8, 'card')}</div>`;
  const rg = d.regime, open = d.open;
  const state = open ? `근무 중 (${hm(open.t)} ${esc(open.kind_name)})` : d.punches.length ? '퇴근' : '근무 전';
  return `<div class="wrap att-m sec-${sec}"><div class="tabs-l1 att-tabs" role="tablist" aria-label="업무 영역">${SECS.map(([k, n]) => `<button class="tab ${sec === k ? 'on' : ''}" role="tab" aria-selected="${sec === k}" data-act="att-sec" data-id="${k}">${n}</button>`).join('')}</div>
    <div class="mb2" data-sec="att"><div class="small muted">캘린더근태</div><h1>내 근태와 일정</h1>
    <div class="badges" aria-label="근태 요약">
      <span class="chip ok" title="${esc(rgDesc(rg))}">${esc(rg.name)}</span>
      <span class="chip" title="${esc(d.regime_source)}">${esc(d.regime_source)}</span>
      <span class="chip">${d.pay_mode === 'comp' ? '초과 → 보상휴가' : '초과 → 연장수당'}</span>
      <span class="chip warn">📍 출퇴근은 모바일 my AI</span>
    </div>
    <div class="badges" aria-label="오늘 상태"><span class="chip">${md(d.date)}</span><span class="chip ${open ? 'ok' : ''}">${state}</span>${d.has_field ? '<span class="chip">외근 기록 있음</span>' : ''}</div></div>
  <div class="grid cal-grid" data-sec="cal">${calHtml()}${todoHtml()}</div>
  <div class="grid att-quad">${secOf('att', weekHtml())}${secOf('att', otHtml())}${secOf('exp', expHtml())}${secOf('att', leaveHtml())}${secOf('att', payHtml())}</div>
  ${calSheet()}${PV.modalHtml()}
  ${S.cfg?.dev ? '' : '<!-- 운영: 개발 도구 숨김 -->'}<details class="devbox small mt" ${S.cfg?.dev ? '' : 'hidden'}><summary style="cursor:pointer"><b>개발 도구</b> <span class="muted">(운영에서는 사용할 수 없음)</span></summary>
   <div class="row end mt"><div><label class="lbl" for="dv-t">서버 가상 시각</label><input id="dv-t" type="datetime-local" class="fld" value="${d.server_now.slice(0, 16)}"></div>
    <button class="btn" data-act="clock-set">적용</button><button class="btn" data-act="clock-real" ${A.clock.fixed ? '' : 'disabled'}>실시간으로</button></div></details></div>`;
}

export async function act(a, el) {
  if (a === 'att-sec') { setSec(el.dataset.id); const p = document.getElementById('page'); if (p) p.scrollTop = 0; return false; }
  const pv = await PV.act(a, el, reloadPay);
  if (pv !== undefined) return pv;
  const uid = S.user.id, c = A.cal;
  if (a === 'cal-view') { c.view = el.dataset.v; c.anchor = c.sel || c.anchor; await loadCal(); return false; }
  if (a === 'cal-nav') { const n = +el.dataset.d; c.anchor = c.view === 'month' ? addMonths(c.anchor, n) : addDays(c.anchor, 14 * n); c.sel = c.anchor; await loadCal(); return false; }
  if (a === 'cal-today') { c.anchor = c.sel = A.day.date; await loadCal(); return false; }
  if (a === 'cal-sel') { c.sel = el.dataset.d; return false; }
  if (calOther() && (a === 'ev-open' || a === 'ev-save' || a === 'ev-del' || a === 'ev-quick')) return toast('다른 사람의 일정은 열람만 가능합니다.'), false;
  if (a === 'ev-open') { A.calForm = blankForm(c.sel || A.day.date); return false; }
  if (a === 'ev-close') { A.calForm = null; return false; }
  if (a === 'ev-quick') { A.calForm = applyQuick(readCalForm(), el.dataset.q, A.day.date); return false; }
  if (a === 'ev-save') {
    const f = readCalForm();
    const err = checkForm(f);
    if (err) return toast(err), false;
    const days = daySlices(f);
    const [s, e] = [days[0].date, days[days.length - 1].date];
    const exist = await calendar.list(uid, s, e);
    const clash = roomClash(days, NO_ROOM.has(f.kind) ? '' : f.room, exist);
    if (clash) return toast(clash), false;
    await calendar.addSeries(uid, {
      days, title: f.title.trim(), scope: f.scope, kind: f.kind, client: f.client.trim(), gcal: f.gcal,
      room: NO_ROOM.has(f.kind) ? '' : f.room, vis: f.vis, who: f.vis === '특정인' ? f.who.trim() : '',
      people: f.people.trim(), detail: f.detail.trim(),
    });
    A.calForm = null;
    c.sel = f.start;
    await loadCal();
    toast('일정을 등록했습니다.');
    return false;
  }
  if (a === 'ev-del') { await calendar.remove(uid, el.dataset.id); await loadCal(); return false; }
  if (a === 'todo-who') {
    const p = (A.people || []).find(x => x.id === el.dataset.id);
    if (p) { A.mention = p; A.todoQ = (A.todoQ || '').replace(/@[^@]*$/, '').trim(); }
    return false;
  }
  if (a === 'todo-clear-who') { A.mention = null; return false; }
  if (a === 'todo-tab') { A.todoTab = el.dataset.v === 'done' ? 'done' : 'open'; return false; }
  if (a === 'todo-add') {
    const raw = (A.todoQ || val('td-n')).trim();
    if (raw.includes('@') && !A.mention) return toast('지시 대상을 목록에서 고르세요.'), false;
    const title = raw.replace(/@[^@]*$/, '').trim();
    if (!title) return toast('할 일을 입력하세요.'), false;
    await todos.add(uid, { title, due: A.todoDue || val('td-due') || c.sel || A.day.date, to: A.mention?.id || '', toName: A.mention?.label || '' });
    A.todoQ = ''; A.todoDue = ''; A.mention = null; A.todoTab = 'open';
    await loadCal(); return false;
  }
  if (a === 'todo-toggle') { await todos.toggle(uid, el.dataset.id); await loadCal(); return false; }
  if (a === 'todo-del') { await todos.remove(uid, el.dataset.id); await loadCal(); return false; }
  if (a === 'wk') A.mon = addDays(A.mon, 7 * +el.dataset.d);
  else if (a === 'otm') { A.otMonth = addMonths(A.otMonth + '-01', +el.dataset.d).slice(0, 7); return false; }
  else if (a === 'expm') { A.expMonth = addMonths(A.expMonth + '-01', +el.dataset.d).slice(0, 7); return false; }
  else if (a === 'exp-add') {
    const date = val('xp-d'), label = val('xp-n').trim(), amt = Number(String(val('xp-a')).replace(/[^0-9]/g, ''));
    if (!date || !label || !amt) return toast('날짜, 내용, 금액을 입력하세요.'), false;
    const r = await post('/expenses', { date, label, amt, receipt: val('xp-r').trim() });
    A.exp = await loadExp(); A.expMonth = monthOf(date); toast(r.dup ? '이미 담긴 내역이라 더 담지 않았습니다. 같은 건이 하나 더 있으면 my AI 에 한 번 더 적고 [한 건 더 담기]를 누르세요.' : '경비 내역에 담았습니다.');
  } else if (a === 'exp-check') {
    const it = A.exp.items.find(x => x.id === el.dataset.id);
    if (it) {
      it.on = !it.on;
      try { await patch('/expenses/' + encodeURIComponent(it.id), { on: it.on }); }
      catch (e) { it.on = !it.on; toast(e.message || '체크를 저장하지 못했습니다.'); }
    }
    return false;
  } else if (a === 'exp-ok') {
    await post('/expenses/months', { month: A.expMonth });
    A.exp = await loadExp();
    toast('체크한 건을 이달 경비 내역으로 확정했습니다.'); return false;
  }
  else if (a === 'lvq') { A.q = addQuarters(A.q, +el.dataset.d); return false; }
  else if (a === 'clock-set') {
    const v = val('dv-t'); if (!v) return toast('시각을 입력하세요.'), false;
    await post('/dev/clock', { now: v.length === 16 ? v + ':00' : v }); A.mon = null; A.cal.anchor = null; toast('서버 가상 시각을 바꿨습니다.');
  } else if (a === 'clock-real') { await post('/dev/clock', { now: null }); A.mon = null; A.cal.anchor = null; toast('실시간으로 돌아갔습니다.'); }
  else if (a === 'ot-cancel') { await post(`/ot-requests/${el.dataset.id}/cancel`); toast('연장 신청을 취소했습니다.'); }
  else if (a === 'ot-add') {
    const r = await post('/ot-requests', { date: val('ot-d'), start: hmVal('ot-f'), end: hmVal('ot-t'), reason: val('ot-r') }); A.otMonth = monthOf(val('ot-d')); toast('초과근무를 신청했습니다.' + (r.warn ? ' ' + r.warn : ''));
  } else if (a === 'leave-add') {
    const h = val('lv-h'), date = val('lv-d'), end = val('lv-e');
    const body = h === 'hours' ? { date, type: val('lv-k'), unit: 'hours', hours: Number(val('lv-n')), pos: val('lv-p') }
      : end && end !== date ? { date, end, type: val('lv-k'), part: h, end_part: val('lv-eh') } : { date, type: val('lv-k'), part: h };
    const r = await post('/leaves', body), b = r.balance;
    A.q = quarterOf(date); toast(`${r.summary} 신청 · 승인 대기. 모두 승인되면 ${b.type} 잔여 ${b.after}${b.unit}`);
  } else if (a === 'leave-cancel') {
    const r = await post(`/leaves/${el.dataset.id}/cancel`);
    toast(`${r.summary} 취소했습니다.${r.kept ? ` 지난 ${r.kept}일은 관리자에게 요청하세요.` : ''}`);
  } else return false;
}

export function input(el) {
  if (String(el?.id || '').startsWith('cf-')) readCalForm();
  if (el?.id === 'td-n') {
    const prev = A.todoQ || '';
    A.todoQ = el.value;
    if (prev.includes('@') || el.value.includes('@')) return 'rerender';
  }
  if (el?.id === 'td-due') A.todoDue = el.value;
}
export async function change(el) {
  if (el?.id === 'cal-who') {
    A.cal.who = el.value && el.value !== S.user.id ? el.value : '';
    A.calForm = null;
    await loadCal();
    return 'rerender';
  }
  if (el?.id === 'td-due') { A.todoDue = el.value; return; }
  if (!String(el?.id || '').startsWith('cf-')) return;
  const f = readCalForm();
  if (el.id === 'cf-scope') {
    const kinds = KINDS[f.scope] || KINDS['내부'];
    if (!kinds.includes(f.kind)) f.kind = kinds[0];
    return 'rerender';
  }
  if (el.id === 'cf-kind' || el.id === 'cf-vis' || el.id === 'cf-all') return 'rerender';
}
