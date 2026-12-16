/**
 * my AI 웹 화면의 주간 칸: 일요일 시작 2주 일정과 남은 투두.
 * 모바일에서는 스타일로 숨긴다. 저장은 캘린더근태와 같은 서버 API 를 쓴다.
 */
import { get } from '../core/api.js';
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { DOW, addDays, dow, md } from '../core/dates.js';
import { calendar, todos } from '../core/extApi.js';

let today = '', start = '', events = [], items = [], hols = new Map(), failed = false;

const iso = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const sundayOf = s => addDays(s, -dow(s));
const SPAN = 14;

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
}

export function shift(n) {
  if (!today) return;
  start = Number(n) === 0 ? sundayOf(today) : addDays(start || sundayOf(today), Number(n) * 7);
}

export async function reload() { await load(today); }

export async function act(a, el) {
  if (a === 'wb-nav') { shift(el.dataset.d); await reload(); return true; }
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

function dayEvents(d) {
  return events.filter(x => x.date === d);
}

function dayRow(d) {
  const list = dayEvents(d);
  const lines = list.length
    ? list.slice(0, 3).map(x => {
      const when = x.allDay ? '종일' : (x.time && x.time !== '00:00' ? x.time : '');
      return `<div class="wb-ev" title="${esc(x.title)}">${when ? `<b class="tabular">${esc(when)}</b> ` : ''}${esc(x.title)}</div>`;
    }).join('') + (list.length > 3 ? `<div class="small muted">외 ${list.length - 3}건</div>` : '')
    : '<div class="small muted">—</div>';
  const hol = hols.get(d);
  const tone = hol ? ' hol' : dow(d) === 6 ? ' sat' : '';
  return `<div class="wb-day${d === today ? ' today' : ''}${tone}"><div class="wb-d"${hol ? ` title="${esc(hol)}"` : ''}>${DOW[dow(d)]} ${+d.slice(8)}</div><div class="wb-list">${lines}</div></div>`;
}

export function html() {
  if (!start) {
    return `<aside class="m-week" aria-label="주간 캘린더와 투두"><div class="sec"><h3>주간 캘린더</h3><div class="small muted">불러오는 중입니다.</div></div></aside>`;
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
  return `<aside class="m-week" aria-label="주간 캘린더와 투두">
    <div class="sec"><h3>주간 캘린더</h3>
      <div class="wb-nav"><button class="btn tiny" type="button" data-act="wb-nav" data-d="-1" aria-label="이전 주">‹</button><b class="grow tc">${md(start)} ~ ${md(end)}</b><button class="btn tiny" type="button" data-act="wb-nav" data-d="1" aria-label="다음 주">›</button></div>
      ${start !== sundayOf(today) ? `<button class="btn tiny" type="button" data-act="wb-nav" data-d="0">이번 주</button>` : ''}
      <div class="wb-days">${body}</div></div>
    <div class="sec"><h3>투두</h3>${todoBody}</div>
  </aside>`;
}
