/**
 * 대화창에 올리는 근태·캘린더 내역.
 * 내역에서 종류를 고르면 그 달을 넘기며 필요한 건만 체크하고, 반영한 건만 카드로 고정된다.
 * 캘린더·투두·경비는 이 브라우저의 내 기록, 초과근무·휴가는 서버 기록이다.
 * 한 카드는 최대 10건이다. 띄우는 것만으로 AI 를 호출하지 않는다.
 * 반영된 문장은 1:1 요약 보관의 원문에 포함된다.
 */
import { get } from '../core/api.js';
import { S } from '../core/state.js';
import { calendar, todos } from '../core/extApi.js';
import { nowIso } from '../core/clock.js';
import { addDays, dayOf, md } from '../core/dates.js';
import { esc, leaveName, skel } from '../core/util.js';

const MAX = 10;
const TITLE = { cal: '캘린더', todo: '투두', ot: '초과근무', exp: '경비', leave: '연차·보상휴가' };
const KINDS = Object.entries(TITLE);
let open = false;
let pick = null;

const monthOf = s => String(s || '').slice(0, 7);
function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  const yy = Math.floor(t / 12), mm = ((t % 12) + 12) % 12;
  return `${yy}-${String(mm + 1).padStart(2, '0')}`;
}
function nextMonth(d) {
  const [y, m] = d.slice(0, 7).split('-').map(Number);
  const t = y * 12 + m;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`;
}
const endOfMonth = d => addDays(nextMonth(d), -1);
const monthLabel = ym => `${ym.slice(0, 4)}년 ${+ym.slice(5)}월`;
const wonTxt = n => Number(n || 0).toLocaleString('ko-KR') + '원';
const spanOf = ym => [ym + '-01', endOfMonth(ym + '-01')];

export const picking = () => !!pick;
export const closePick = () => { pick = null; };
export const close = () => { open = false; };
export const toggle = () => { open = !open; };

export function buttonHtml() {
  const on = open || !!pick;
  return `<button class="btn" data-act="rec-open" aria-expanded="${on}" title="필요한 내역만 골라 대화에 올립니다">내역</button>`;
}

export function menuHtml() {
  if (pick) return pickHtml();
  if (!open) return '';
  const btns = KINDS.map(([id, label]) => `<button class="btn" data-act="rec-pick" data-kind="${id}">${label}</button>`).join('');
  return `<div class="m-chip-sub" role="group" aria-label="대화에 올릴 내역">${btns}</div>`;
}

function pickHtml() {
  const n = pick.items.filter(x => x.on).length;
  const list = pick.loading
    ? skel(5, 'list')
    : (pick.items.map(it => `<button type="button" class="rec-row${it.on ? ' on' : ''}" data-act="rec-check" data-id="${esc(it.id)}" aria-pressed="${it.on}"><span class="rec-box" aria-hidden="true">${it.on ? '✓' : ''}</span><span>${esc(it.label)}</span></button>`).join('')
      || '<div class="small muted">이 달 내역이 없습니다.</div>');
  return `<div class="rec-pick" role="group" aria-label="${esc(TITLE[pick.kind])} 선택">
    <div class="rec-nav"><button class="btn" data-act="rec-shift" data-d="-1" aria-label="이전 달">‹</button><b>${esc(TITLE[pick.kind])} · ${monthLabel(pick.month)}</b><button class="btn" data-act="rec-shift" data-d="1" aria-label="다음 달">›</button></div>
    ${pick.note ? `<div class="small muted">${esc(pick.note)}</div>` : ''}
    <div class="rec-list">${list}</div>
    <div class="rec-act"><button class="btn" data-act="rec-close">닫기</button><button class="btn btn-p" data-act="rec-apply" ${n ? '' : 'disabled'}>선택 ${n}건 반영</button></div>
  </div>`;
}

async function rowsOf(kind, ym) {
  const uid = S.user.id;
  const [from, to] = spanOf(ym);
  const inMonth = row => String(row.date || row.due || '').slice(0, 7) === ym;
  if (kind === 'cal') {
    const rows = await calendar.list(uid, from, to);
    return { note: '내 일정', items: rows.map(ev => {
      const when = ev.allDay ? '종일' : [ev.time, ev.end].filter(Boolean).join('~');
      return { id: ev.id, label: `${md(ev.date)}${when ? ' ' + when : ''} ${ev.title || '제목 없음'}${ev.room ? ' · ' + ev.room : ''}` };
    }) };
  }
  if (kind === 'todo') {
    const rows = (await todos.list(uid)).filter(t => {
      const due = /^\d{4}-\d{2}-\d{2}/.test(t.due || '') ? t.due.slice(0, 10) : '';
      return (due || dayOf(nowIso())).slice(0, 7) === ym;
    }).sort((a, b) => (a.done === b.done ? 0 : a.done ? 1 : -1));
    return { note: '진행과 완료', items: rows.map(t => {
      const due = /^\d{4}-\d{2}-\d{2}/.test(t.due || '') ? md(t.due.slice(0, 10)) : (t.due || '');
      const who = t.kind === 'assigned' && t.from ? t.from : (t.toName || '');
      return { id: t.id, label: `${t.done ? '완료' : '진행'} ${t.title || '제목 없음'}${due ? ' · ' + due : ''}${who ? ' · ' + who : ''}` };
    }) };
  }
  if (kind === 'ot') {
    const rows = (await get('/ot-requests')).filter(inMonth).sort((a, b) => (a.date < b.date ? -1 : 1));
    return { items: rows.map(r => ({ id: r.id, label: `${md(r.date)} ${r.from}~${r.to} ${r.reason || ''} · ${r.status || '대기'}`.replace(/\s+/g, ' ').trim() })) };
  }
  if (kind === 'exp') {
    let bag = { items: [] };
    try { bag = JSON.parse(localStorage.getItem('wh_my_exp_' + uid) || '{}'); } catch { bag = { items: [] }; }
    const rows = (bag.items || []).filter(inMonth);
    return { items: rows.map((it, i) => ({ id: it.id || `${it.date}-${i}`, amt: Number(it.amt || 0), label: `${md(it.date)} ${it.label || '내용 없음'} ${wonTxt(it.amt)}` })) };
  }
  const [rows, bal] = await Promise.all([get('/leaves'), get('/leaves/balance')]);
  const list = rows.filter(inMonth).sort((a, b) => (a.date < b.date ? -1 : 1));
  const note = ym === monthOf(dayOf(nowIso()))
    ? `현재 잔여 · 연차 ${Number(bal.annual_left || 0).toFixed(2)}일 · 보상휴가 ${Number(bal.comp_balance || 0).toFixed(2)}시간`
    : '';
  return { note, items: list.map(l => ({ id: l.id, label: `${md(l.date)} ${leaveName(l)} ${l.hours}h · ${l.status || '승인'}` })) };
}

async function fill() {
  const cur = pick;
  if (!cur) return;
  cur.loading = true;
  const got = await rowsOf(cur.kind, cur.month);
  if (pick !== cur) return;
  cur.items = (got.items || []).map(it => ({ ...it, on: false }));
  cur.note = got.note || '';
  cur.loading = false;
}

export async function openKind(kind) {
  if (!TITLE[kind]) return;
  open = false;
  pick = { kind, month: monthOf(dayOf(nowIso())), items: [], note: '', loading: true };
  try { await fill(); }
  catch (e) { pick = null; throw e; }
}

export async function shift(delta) {
  if (!pick) return;
  pick.month = addMonths(pick.month, delta);
  await fill();
}

export function toggleItem(id) {
  const it = pick?.items.find(x => x.id === id);
  if (!it) return;
  if (!it.on && pick.items.filter(x => x.on).length >= MAX) return 'full';
  it.on = !it.on;
}

function sheet(kind, title, period, lines, note) {
  return { kind, title, period, lines, more: 0, note: note || '', at: dayOf(nowIso()) };
}

export function apply() {
  if (!pick) return null;
  const chosen = pick.items.filter(x => x.on);
  if (!chosen.length) return null;
  const note = pick.kind === 'exp'
    ? `선택 ${chosen.length}건 · ${wonTxt(chosen.reduce((s, it) => s + Number(it.amt || 0), 0))}`
    : (pick.note || '');
  const made = sheet(pick.kind, TITLE[pick.kind], monthLabel(pick.month), chosen.map(x => x.label), note);
  pick = null;
  open = false;
  return made;
}

export function html(s) {
  if (!s) return '';
  const items = (s.lines || []).map(l => `<li>${esc(l)}</li>`).join('');
  return `<article class="rec-card"><div class="small muted">내역 · ${esc(s.period || '')}${s.at ? ' · ' + esc(s.at) : ''}</div>
    <h3>${esc(s.title || '내역')}</h3>${s.note ? `<div class="small">${esc(s.note)}</div>` : ''}
    <ul>${items}</ul>${s.more ? `<div class="small muted">외 ${s.more}건</div>` : ''}</article>`;
}

export function plain(s) {
  if (!s) return '';
  const body = (s.lines || []).join('\n');
  return `대화에 올린 내역 [${s.title} · ${s.period}]${s.note ? ' ' + s.note : ''}\n${body}${s.more ? `\n외 ${s.more}건` : ''}`;
}
