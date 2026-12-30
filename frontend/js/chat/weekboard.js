/**
 * my AI 웹 화면의 주간 칸: 일요일 시작 2주의 휴가·연장근무(신청/승인)·일정·마감 투두와, 아래에 남은 투두 목록.
 * 휴가·연장은 우측 정보 패널이 받아 둔 목록(panel.state)을 그대로 쓴다. 반려·취소된 신청은 표시하지 않는다.
 * 넓은 화면(1280px~)은 옆 칸, 좁은 화면은 대화 위 한 주 띠(strip)와 옆 서랍(2주 전체·투두). 저장은 캘린더근태와 같은 서버 API 를 쓴다.
 */
import { get } from '../core/api.js';
import { S } from '../core/state.js';
import { esc, leaveName } from '../core/util.js';
import { DOW, addDays, dow, md } from '../core/dates.js';
import { calendar, todos } from '../core/extApi.js';
import { state as info } from './panel.js';

let today = '', start = '', events = [], items = [], hols = new Map(), failed = false, picked = '';

const iso = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const sundayOf = s => addDays(s, -dow(s));
const SPAN = 14, DAY_MAX = 5;

export async function load(day) {
  today = day || today;
  if (!today) return;
  if (!start) start = sundayOf(today);
  failed = false;
  try {
    const uid = S.user?.id;
    const end = addDays(start, SPAN - 1);
    const [ev, td, hs] = await Promise.all([
      calendar.list(uid, start, end),
      todos.list(uid),
      get(`/calendar/holidays?start=${start}&end=${end}`),
    ]);
    events = Array.isArray(ev) ? ev : [];
    items = Array.isArray(td) ? td : [];
    hols = new Map((Array.isArray(hs) ? hs : []).filter(h => h.d).map(h => [h.d, h.n || '공휴일']));
  } catch {
    failed = true;
    events = [];
    items = [];
    hols = new Map();
  }
  if (month) await loadMonth();                         // 신청·등록 뒤 펼쳐 둔 한 달 캘린더도 새로
}

/** 오늘 안내 카드 안의 한 달 캘린더. 한 번에 카드 하나만 펼친다. 대화에는 저장하지 않는다(새로 고치면 접힘). */
let month = null, monthSeq = 0;     // { mid, first:'YYYY-MM-01', sel, events, hols, state:'load'|'ok'|'fail' }
const monthRange = first => {
  const s = sundayOf(first), last = addDays(nextMonth(first, 1), -1);
  return [s, addDays(last, 6 - dow(last))];
};
function nextMonth(first, n) {
  const t = +first.slice(0, 4) * 12 + +first.slice(5, 7) - 1 + n;
  return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}-01`;
}
async function loadMonth() {
  const m = month, seq = ++monthSeq;
  if (!m) return;
  const [s, e] = monthRange(m.first);
  try {
    const [ev, hs, lv, ot] = await Promise.all([calendar.list(S.user?.id, s, e), get(`/calendar/holidays?start=${s}&end=${e}`), get('/leaves'), get('/ot-requests')]);
    if (seq !== monthSeq) return;                       // 그 사이 다른 달로 넘겼으면 버린다
    Object.assign(info, { lv, ot });                    // 다른 화면에서 방금 신청한 것도 보이게
    Object.assign(m, { events: ev || [], hols: new Map((hs || []).filter(h => h.d).map(h => [h.d, h.n || '공휴일'])), state: 'ok' });
  } catch { if (seq === monthSeq) m.state = 'fail'; }
}
/** 누르면 바로 바뀌는 부분만 처리하고, 새로 받을 것이 있으면 그 Promise 를 돌려준다. */
export function monthAct(a, el) {
  if (a === 'bm-toggle') {
    if (month?.mid === el.dataset.mid) { month = null; monthSeq++; return null; }
    month = { mid: el.dataset.mid, first: today.slice(0, 7) + '-01', sel: today, events: [], hols: new Map(), state: 'load' };
    return loadMonth();
  }
  if (!month) return null;
  if (a === 'bm-day') { month.sel = el.dataset.d; return null; }
  const first = +el.dataset.d ? nextMonth(month.first, +el.dataset.d) : today.slice(0, 7) + '-01';
  Object.assign(month, { first, sel: first.slice(0, 7) === today.slice(0, 7) ? today : '', events: [], hols: new Map(), state: 'load' });
  return loadMonth();
}
export const monthOpen = mid => !!month && month.mid === mid;
export function monthHtml(mid) {
  if (!monthOpen(mid)) return '';
  const m = month, [s, e] = monthRange(m.first), days = [];
  for (let d = s; d <= e; d = addDays(d, 1)) days.push(d);
  const ready = m.state === 'ok';
  const cell = d => {
    const list = ready ? dayLines(d, m.events) : [], hol = m.hols.get(d), out = d.slice(0, 7) !== m.first.slice(0, 7);
    const tone = hol ? ' hol' : dow(d) === 6 ? ' sat' : dow(d) === 0 ? ' sun' : '';
    return `<button type="button" class="bm-c${out ? ' out' : ''}${tone}${d === today ? ' today' : ''}${d === m.sel ? ' on' : ''}" data-act="bm-day" data-d="${d}" aria-pressed="${d === m.sel}" aria-label="${esc(`${md(d)}${hol ? ' ' + hol : ''} ${list.length ? list.map(x => x.tip).join(', ') : '일정 없음'}`)}">
      <span class="ws-n">${+d.slice(8)}</span>${list.slice(0, 2).map(x => `<i class="wb-st ${x.tone}">${MINI[x.kind] || x.kind}</i>`).join('')}${list.length > 2 ? `<i class="ws-more">+${list.length - 2}</i>` : ''}</button>`;
  };
  const list = ready && m.sel ? dayLines(m.sel, m.events) : [];
  const detail = m.state === 'load' ? '<div class="small muted" aria-live="polite">불러오는 중입니다.</div>'
    : m.state === 'fail' ? '<div class="small muted">일정을 불러오지 못했습니다. 달을 다시 넘겨 보세요.</div>'
      : !m.sel ? '<div class="small muted">날짜를 누르면 그날 내용이 보입니다.</div>'
        : `<b class="small">${md(m.sel)}${m.hols.get(m.sel) ? ` <span class="muted">${esc(m.hols.get(m.sel))}</span>` : ''}</b>${list.map(x => `<div class="ws-line">${x.html}${x.more ? ` <span class="muted">· ${esc(x.more)}</span>` : ''}</div>`).join('') || '<div class="small muted">일정·휴가·연장이 없습니다.</div>'}`;
  return `<div class="br-cal" id="br-cal" role="region" aria-label="한 달 캘린더">
    <div class="bm-nav"><button type="button" class="btn tiny" data-act="bm-nav" data-d="-1" aria-label="이전 달">‹</button><b class="grow tc">${m.first.slice(0, 4)}년 ${+m.first.slice(5, 7)}월</b><button type="button" class="btn tiny" data-act="bm-nav" data-d="0">오늘</button><button type="button" class="btn tiny" data-act="bm-nav" data-d="1" aria-label="다음 달">›</button></div>
    <div class="bm-g bm-h" aria-hidden="true">${DOW.map(x => `<span>${x}</span>`).join('')}</div><div class="bm-g">${days.map(cell).join('')}</div>
    <div class="bm-day">${detail}</div>
    <div class="bm-foot"><span class="small muted"><i class="wb-st ok">승인</i> <i class="wb-st wait">신청</i></span><button type="button" class="btn btn-p" data-act="page" data-id="att" data-sec="att">캘린더/근태로 이동 →</button></div></div>`;
}

export function shift(n) {
  if (!today) return;
  picked = '';
  start = Number(n) === 0 ? sundayOf(today) : addDays(start || sundayOf(today), Number(n) * 7);
}

export async function reload() { await load(today); }

export async function act(a, el) {
  if (a === 'wb-nav') { shift(el.dataset.d); await reload(); return true; }
  if (a === 'wb-day') { picked = picked === el.dataset.d ? '' : el.dataset.d; return true; }
  if (a === 'wb-toggle') {
    await todos.toggle(S.user?.id, el.dataset.id);
    await reload();
    return true;
  }
  return false;
}

function weekTodos() {
  const sun = addDays(start, SPAN - 1);
  return items.filter(t => !t.done).filter(t => {
    if (!iso(t.due)) return true;
    return t.due <= sun;
  }).sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999')) || String(a.title).localeCompare(String(b.title)));
}

function dayEvents(d, evs = events) {
  return evs.filter(x => x.date === d);
}

/** 신청 한 줄 = [신청|승인] [종류] 내용. 대기 = '신청'. 반려·취소는 뺀다. */
const LIVE = { 대기: '신청', 승인: '승인' };
const badge = (cls, text) => `<span class="wb-st ${cls}">${text}</span>`;
const reqLine = (status, cls, kind, text, more = '') => ({
  kind, tone: status === '승인' ? 'ok' : 'wait', more,
  tip: `${LIVE[status]} · ${kind} ${text}${more ? ' · ' + more : ''}`,
  html: `${badge(status === '승인' ? 'ok' : 'wait', LIVE[status])} ${badge(cls, kind)} ${esc(text)}`,
});
/** 휴가 종류: 연차 종일 = 휴가, 연차 반일 = 반차, 보상휴가는 단위와 관계없이 보상휴가 */
function leaveLine(l) {
  const st = l.status || '승인', half = l.half === 'am' || l.unit === 'am' ? '오전' : l.half === 'pm' || l.unit === 'pm' ? '오후' : '';
  if (l.type === '보상휴가') return reqLine(st, 'k-comp', '보상휴가', l.unit === 'hours' ? (l.label || `${l.hours}시간`) : half ? `${half}반차` : '종일');
  return half ? reqLine(st, 'k-half', '반차', half) : reqLine(st, 'k-leave', '휴가', leaveName(l));
}

/** 하루에 보여 줄 줄들: 휴가 → 연장 → 일정 → 마감 투두 */
function dayLines(d, evs = events) {
  const lv = (info.lv || []).filter(l => l.date === d && LIVE[l.status || '승인']).map(leaveLine);
  const ot = (info.ot || []).filter(r => r.date === d && LIVE[r.status]).sort((a, b) => (a.from < b.from ? -1 : 1))
    .map(r => reqLine(r.status, 'k-ot', '연장', `${r.from}~${r.to}`, r.reason || ''));
  const ev = dayEvents(d, evs).map(x => {
    const when = x.allDay ? '종일' : (x.time && x.time !== '00:00' ? x.time : '');
    return { kind: '일정', tone: '', tip: x.title, html: `${when ? `<b class="tabular">${esc(when)}</b> ` : ''}${esc(x.title)}` };
  });
  const td = items.filter(t => !t.done && t.due === d).map(t => ({ kind: '투두', tone: '', tip: `투두 마감 · ${t.title}`, html: `${badge('', '투두')} ${esc(t.title)}` }));
  return [...lv, ...ot, ...ev, ...td];
}

const toneOf = d => (hols.get(d) ? ' hol' : dow(d) === 6 ? ' sat' : '');
const MINI = { 보상휴가: '보상' };

/** 좁은 화면(휴대폰·태블릿): 대화 머리말 아래 한 주 띠. 날짜를 누르면 그날 내용이 펼쳐진다. 넓은 화면에서는 스타일로 숨긴다. */
export function strip() {
  if (!start) return '';
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i)), away = start !== sundayOf(today);
  const cells = days.map(d => {
    const list = failed ? [] : dayLines(d), a = list[0];
    const label = `${md(d)}${hols.get(d) ? ' ' + hols.get(d) : ''}${list.length ? ' ' + list.map(x => x.tip).join(', ') : ' 일정 없음'}`;
    return `<button type="button" class="ws-day${d === today ? ' today' : ''}${d === picked ? ' on' : ''}${toneOf(d)}" data-act="wb-day" data-d="${d}" aria-expanded="${d === picked}" aria-label="${esc(label)}">
      <span class="ws-w">${DOW[dow(d)]}</span><span class="ws-n">${+d.slice(8)}</span><span class="ws-b">${a ? `<i class="wb-st ${a.tone}">${MINI[a.kind] || a.kind}</i>${list.length > 1 ? `<i class="ws-more">+${list.length - 1}</i>` : ''}` : ''}</span></button>`;
  }).join('');
  const list = picked && !failed ? dayLines(picked) : [];
  const open = picked ? `<div class="ws-open"><div class="row" style="flex-wrap:nowrap"><b class="grow">${md(picked)}${hols.get(picked) ? ` <span class="small muted">${esc(hols.get(picked))}</span>` : ''}</b>
      <button class="btn tiny" type="button" data-act="wb-full">2주 전체 · 투두</button><button class="btn tiny" type="button" data-act="wb-day" data-d="${picked}" aria-label="접기">✕</button></div>
      <div class="ws-lines">${failed ? '<div class="small muted">일정을 불러오지 못했습니다.</div>' : list.map(x => `<div class="ws-line">${x.html}${x.more ? ` <span class="muted">· ${esc(x.more)}</span>` : ''}</div>`).join('') || '<div class="small muted">일정·휴가·연장이 없습니다.</div>'}</div></div>` : '';
  return `<section class="m-strip" aria-label="주간 캘린더">${away ? `<div class="ws-away"><span>${md(days[0])} ~ ${md(days[6])}</span><button class="btn tiny" type="button" data-act="wb-nav" data-d="0">이번 주</button></div>` : ''}
    <div class="ws-row"><button type="button" class="ws-nav" data-act="wb-nav" data-d="-1" aria-label="이전 주">‹</button>${cells}<button type="button" class="ws-nav" data-act="wb-nav" data-d="1" aria-label="다음 주">›</button></div>${open}</section>`;
}

function dayRow(d) {
  const list = dayLines(d), rest = list.slice(DAY_MAX);
  const lines = list.length
    ? list.slice(0, DAY_MAX).map(x => `<div class="wb-ev" title="${esc(x.tip)}">${x.html}</div>`).join('')
      + (rest.length ? `<div class="small muted" title="${esc(rest.map(x => x.tip).join('\n'))}">외 ${rest.length}건</div>` : '')
    : '<div class="small muted">—</div>';
  const hol = hols.get(d);
  const tone = hol ? ' hol' : dow(d) === 6 ? ' sat' : '';
  return `<div class="wb-day${d === today ? ' today' : ''}${tone}"><div class="wb-d"${hol ? ` title="${esc(hol)}"` : ''}>${DOW[dow(d)]} ${+d.slice(8)}</div><div class="wb-list">${lines}</div></div>`;
}

export function reset() { start = ''; picked = ''; events = []; items = []; month = null; monthSeq++; }

/** drawer = 좁은 화면에서 옆 서랍으로 연 상태 */
export function html(drawer) {
  if (!start) {
    return `<aside class="m-week${drawer ? ' open' : ''}" aria-label="주간 캘린더와 투두"><div class="sec"><h3>주간 캘린더</h3><div class="small muted">불러오는 중입니다.</div></div></aside>`;
  }
  const end = addDays(start, SPAN - 1);
  const days = [];
  for (let i = 0; i < SPAN; i++) days.push(addDays(start, i));
  const body = failed
    ? '<div class="small muted">일정을 불러오지 못했습니다.</div>'
    : `<div class="wb-week">${days.slice(0, 7).map(dayRow).join('')}</div><div class="wb-week">${days.slice(7).map(dayRow).join('')}</div>`;
  const open = weekTodos();
  const todoBody = failed
    ? ''
    : (open.length ? open.map(t => {
      const who = t.kind === 'assigned' ? (t.from ? ` · ${t.from}` : '') : (t.toName ? ` · ${t.toName}` : '');
      const due = t.due ? ` <span class="muted">${esc(iso(t.due) ? md(t.due) : t.due)}</span>` : '';
      return `<label class="wb-todo" data-act="wb-toggle" data-id="${esc(t.id)}"><input type="checkbox" tabindex="-1" aria-label="완료"><span>${esc(t.title)}${esc(who)}${due}</span></label>`;
    }).join('') : '<div class="small muted">이 2주에 남은 투두가 없습니다.</div>');
  return `<aside class="m-week${drawer ? ' open' : ''}" aria-label="주간 캘린더와 투두">
    <div class="sec"><h3>주간 캘린더</h3>
      <div class="wb-nav"><button class="btn tiny" type="button" data-act="wb-nav" data-d="-1" aria-label="이전 주">‹</button><b class="grow tc">${md(start)} ~ ${md(end)}</b><button class="btn tiny" type="button" data-act="wb-nav" data-d="1" aria-label="다음 주">›</button></div>
      ${start !== sundayOf(today) ? `<button class="btn tiny" type="button" data-act="wb-nav" data-d="0">이번 주</button>` : ''}
      <div class="wb-days">${body}</div></div>
    <div class="sec"><h3>투두</h3>${todoBody}</div>
  </aside>`;
}
