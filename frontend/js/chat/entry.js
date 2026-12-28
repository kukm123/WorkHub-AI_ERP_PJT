/**
 * my AI 일정·투두 등록 양식 카드(v4.96).
 * AI 가 대화로 모은 항목(서버 entry_service 가 다듬고 검사함)을 카드로 보여 주고, 사용자가 확정해야 저장한다.
 *   [입력] 기존 저장 API(일정 /calendar/events · 투두 /todos)로 저장 · [수정] 항목을 카드 안에서 직접 고침 · [취소] 저장하지 않음
 * 말로 고치면('3시로 바꿔') AI 가 새 카드를 내고, 입력 전인 이전 카드는 '새 양식으로 바뀜'이 된다.
 * 일정 규칙은 캘린더 입력 화면과 같다(calForm.checkForm · daySlices). 반복 일정은 다루지 않는다.
 * v5.5 빈칸 양식(form): 빠진 항목이 있으면 AI 가 말로 묻는 것과 함께, 받은 값을 채운 양식이 바로 입력 칸으로 열린다.
 *   양식에 적고 [입력](검사 후 저장)하거나, 말로 답하면 AI 가 새 양식을 낸다(이 양식은 '새 양식으로 바뀜').
 */
import { get } from '../core/api.js';
import { md } from '../core/dates.js';
import { calendar, todos } from '../core/extApi.js';
import { S } from '../core/state.js';
import { chip, esc } from '../core/util.js';
import { CLIENT_KINDS, KINDS, NO_ROOM, ROOMS, VIS, checkForm, daySlices } from '../pages/calForm.js';
import * as M from './messages.js';
import * as OP from './orgpick.js';

let people = null;                                         // 투두 지시·요청 대상(서버가 권한으로 거른 목록)
export const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
const opt = (list, cur) => list.map(v => (Array.isArray(v) ? v : [v, v])).map(([v, l]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('');

/** 카드 내용 줄(보기 · 대화 이력 공용) */
function rows(e) {
  if (e.type === 'todo') {
    return [['제목', e.title], ['기한', e.due ? (e.due === e.date ? `${md(e.due)} (당일)` : md(e.due)) : '당일'],
      ['담당', e.to ? `${e.toName}에게 지시·요청` : '내가 하는 일'], ['상세', e.detail], ['표준 업무 시간', e.wbs != null ? `${e.wbs}hr(WBS)` : '']].filter(r => r[1]);
  }
  const when = e.allDay ? (e.start === e.end ? `${md(e.start)} 종일` : `${md(e.start)} ~ ${md(e.end)} 종일`)
    : e.start === e.end ? `${md(e.start)} ${e.startTime}~${e.endTime}` : `${md(e.start)} ${e.startTime} ~ ${md(e.end)} ${e.endTime}`;
  const rep = e.dates?.length ? `${e.repeat === 'daily' ? '평일 매일' : '매주'} ${e.dates.length}회: ${e.dates.map(d => md(d)).join(', ')}` : '';   // v5.3 반복 일정 날짜
  return [['구분', `${e.scope} · ${e.kind}`], ['제목', e.title], ['시간', rep ? `${e.allDay ? '종일' : `${e.startTime}~${e.endTime}`}` : when], ['반복', rep], ['거래처', e.client], ['회의실', e.room],
    ['함께할 사람', e.people], ['공개 범위', e.vis === '특정인' ? `특정인(${e.who})` : e.vis], ['상세', e.detail]].filter(r => r[1]);
}

/** v5.0 채팅으로 입력했을 때 답하는 한 줄(서버 entry_service.summary 와 같은 꼴) */
export const summaryOf = e => e.type === 'todo'
  ? `투두: ${e.title}${e.to ? ` · ${e.toName}에게` : ''}`
  : `일정: ${md(e.start)} ${e.allDay ? '종일' : `${e.startTime}~${e.endTime}`} ${e.title}${e.dates?.length > 1 ? ` · 반복 ${e.dates.length}회` : ''}`;

/** 대화 이력에 넣는 한 줄(말로 고칠 때 AI 가 현재 카드 내용을 알게) */
export const historyText = c => {
  const e = (c.form && c.draft) || c.entry;
  const tag = c.form && c.state === 'edit' ? `[등록 양식 · 빈칸 있음${c.missing?.length ? `(빠진 항목: ${c.missing.join(', ')})` : ''}]` : '[등록 양식 · 입력 전]';
  return `${tag} ${e.type === 'todo' ? '투두' : '일정'}: ${rows(e).map(([k, v]) => `${k}=${v}`).join(', ')}`;
};

function editHtml(mid, e) {
  const id = k => `en-${esc(mid)}-${k}`;
  const field = (k, label, inner) => `<div class="en-f"><label class="lbl" for="${id(k)}">${label}</label>${inner}</div>`;
  const text = (k, label, v, max = 80) => field(k, label, `<input id="${id(k)}" class="fld" data-mid="${esc(mid)}" data-ef="${k}" maxlength="${max}" value="${esc(v || '')}">`);
  if (e.type === 'todo') {
    const who = [['', '내가 하는 일'], ...(people || []).map(p => [p.id, p.label])];
    if (e.to && !who.some(([v]) => v === e.to)) who.push([e.to, e.toName]);
    return `<div class="en-grid">${text('title', '제목', e.title)}
      ${field('due', '기한', `<input id="${id('due')}" type="date" class="fld" data-mid="${esc(mid)}" data-ef="due" value="${esc(e.due || '')}">`)}
      ${field('to', '담당', `<select id="${id('to')}" class="sel" data-mid="${esc(mid)}" data-ef="to">${opt(who, e.to || '')}</select>`)}
      ${field('detail', '상세', `<textarea id="${id('detail')}" class="fld" data-mid="${esc(mid)}" data-ef="detail" rows="2" maxlength="500">${esc(e.detail || '')}</textarea>`)}</div>
      ${e.wbs != null ? `<div class="small muted mt">표준 업무 시간 ${e.wbs}hr(WBS)은 임의로 수정할 수 없습니다.</div>` : ''}`;
  }
  const kinds = Object.entries(KINDS).flatMap(([s, ks]) => ks.map(k => [`${s}|${k}`, `${s} · ${k}`]));
  return `<div class="en-grid">${field('sk', '구분 · 종류', `<select id="${id('sk')}" class="sel" data-mid="${esc(mid)}" data-ef="sk">${opt(kinds, `${e.scope}|${e.kind}`)}</select>`)}
    ${text('title', '제목', e.title)}
    ${field('start', '시작일', `<input id="${id('start')}" type="date" class="fld" data-mid="${esc(mid)}" data-ef="start" value="${esc(e.start)}">`)}
    ${field('end', '종료일', `<input id="${id('end')}" type="date" class="fld" data-mid="${esc(mid)}" data-ef="end" value="${esc(e.end)}">`)}
    ${field('allDay', '종일', `<label class="row" style="gap:.35rem;align-items:center"><input id="${id('allDay')}" type="checkbox" data-mid="${esc(mid)}" data-ef="allDay"${e.allDay ? ' checked' : ''}> 종일 일정</label>`)}
    ${field('startTime', '시작 시각', `<select id="${id('startTime')}" class="sel" data-mid="${esc(mid)}" data-ef="startTime">${opt(TIMES, e.startTime || '09:00')}</select>`)}
    ${field('endTime', '종료 시각', `<select id="${id('endTime')}" class="sel" data-mid="${esc(mid)}" data-ef="endTime">${opt(TIMES, e.endTime || '10:00')}</select>`)}
    ${text('client', '거래처', e.client)}
    ${field('room', '회의실', `<select id="${id('room')}" class="sel" data-mid="${esc(mid)}" data-ef="room">${opt([['', '선택 안 함'], ...ROOMS], e.room || '')}</select>`)}
    ${text('people', '함께할 사람', e.people)}<div style="grid-column:1 / -1">${OP.html(mid, e.people)}</div>
    ${field('vis', '공개 범위', `<select id="${id('vis')}" class="sel" data-mid="${esc(mid)}" data-ef="vis">${opt(VIS, e.vis || '전사')}</select>`)}
    ${text('who', '특정인', e.who)}
    ${field('detail', '상세', `<textarea id="${id('detail')}" class="fld" data-mid="${esc(mid)}" data-ef="detail" rows="2" maxlength="500">${esc(e.detail || '')}</textarea>`)}</div>`;
}

export function cardHtml(m) {
  const c = m.card, e = c.entry || {};
  const kind = e.type === 'todo' ? '투두 등록' : '일정 등록';
  const day = e.type === 'todo' ? e.date || e.due : e.start;
  const meta = day ? md(day) : '날짜 미정';
  const btn = (what, label, primary = false) => `<button type="button" class="btn${primary ? ' btn-p' : ''}" data-act="entry-do" data-do="${what}" data-mid="${esc(m.id)}">${label}</button>`;
  const lock = m.demo;
  let foot;
  if (c.state === 'done') foot = chip('입력함', 'ok') + (c.note ? ` <span class="small muted">${esc(c.note)}</span>` : '');
  else if (c.state === 'cancel') foot = chip('취소함');
  else if (c.state === 'replaced') foot = `${chip('새 양식으로 바뀜')} <span class="small muted">아래 새 양식에서 확인하세요.</span>`;
  else if (c.state === 'saving') foot = '<span class="small muted">저장하는 중…</span>';
  else if (c.state === 'edit' && c.form) foot = lock ? '' : `${btn('formrun', '입력', true)}${btn('cancel', '취소')}`;   // v5.5 빈칸 양식
  else if (c.state === 'edit') foot = `${btn('apply', '수정 적용', true)}${btn('back', '수정 취소')}`;
  else foot = lock ? '' : `${btn('run', '입력', true)}${btn('edit', '수정')}${btn('cancel', '취소')}`;
  const body = c.state === 'edit' ? editHtml(m.id, c.draft || e)
    : `<dl class="en-rows">${rows(e).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  const head = c.state === 'done' || c.state === 'cancel' || c.state === 'replaced' ? '' : ' · 아직 저장되지 않았습니다';
  const need = c.form && c.state === 'edit' && c.missing?.length ? `<div class="small mt">빠진 항목: <b>${esc(c.missing.join(', '))}</b> — 양식에 적고 [입력]을 누르거나 말로 알려 주세요.</div>` : '';
  return `<div class="card en ${c.state || ''}"><div class="card-k">${kind} · ${meta}${head}</div>${need}${body}
    ${c.err ? `<div class="small en-err mt" role="alert">${esc(c.err)}</div>` : ''}<div class="row mt" style="gap:.4rem;flex-wrap:wrap">${foot}</div></div>`;
}

/** AI 가 낸 새 양식: 입력 전인 이전 양식은 '바뀜'으로. v5.5 opt.form 이면 빈칸 양식(입력 칸이 열린 채로) */
export function show(entry, opt = {}) {
  for (const x of M.todayList()) if (x.kind === 'card' && x.card?.type === 'entry' && ['', 'edit'].includes(x.card.state || '')) Object.assign(x.card, { state: 'replaced', err: '', draft: undefined });
  if (!opt.form) return M.card({ type: 'entry', entry, state: '' });
  const m = M.card({ type: 'entry', entry, state: 'edit', form: true, missing: opt.missing || [], draft: { ...entry } });
  if (entry.type === 'todo' && !people) {                  // 담당 목록(지시·요청)은 받아 오는 대로 다시 그린다
    get('/todo/assignees').then(p => { people = p; globalThis.dispatchEvent(new Event('wh:render')); }).catch(() => { people = []; });
  }
  return m;
}

function readForm(mid, e) {
  const v = k => document.getElementById(`en-${mid}-${k}`);
  const val = k => (v(k)?.value ?? '').trim();
  if (e.type === 'todo') {
    const to = val('to');
    const p = (people || []).find(x => x.id === to);
    return { ...e, title: val('title'), due: val('due') || e.date, detail: val('detail'), to, toName: to ? (p?.label || e.toName) : '' };
  }
  const [scope, kind] = val('sk').split('|');
  const allDay = !!v('allDay')?.checked;
  return { ...e, scope, kind, title: val('title'), start: val('start'), end: val('end') || val('start'), allDay,
    startTime: allDay ? '' : val('startTime'), endTime: allDay ? '' : val('endTime'), client: val('client'),
    room: NO_ROOM.has(kind) ? '' : val('room'), people: val('people'), vis: val('vis') || '전사', who: val('who'), detail: val('detail') };
}

function checkEntry(e) {
  if (e.type === 'todo') {
    if (!e.title) return '제목을 입력하세요.';
    if (e.due && e.date && e.due < e.date) return '기한은 오늘 이후여야 합니다.';
    return '';
  }
  const f = { ...e, startTime: e.startTime || '09:00', endTime: e.endTime || '10:00' };
  const bad = checkForm(f);
  if (bad) return bad;
  if (CLIENT_KINDS.has(e.kind) && !e.client) return '거래처를 입력하세요.';
  return '';
}

async function save(e) {
  const uid = S.user?.id;
  if (e.type === 'todo') {
    await todos.add(uid, { title: e.title, due: e.due || e.date, detail: e.detail || undefined, to: e.to || '', toName: e.toName || '',
      ...(e.wbs != null ? { wbs: e.wbs, wbsFrom: 'ai' } : {}) });
    return e.to ? `${e.toName}님 투두에도 들어갔습니다.` : '캘린더근태 › 투두에서 볼 수 있습니다.';
  }
  const f = { ...e, startTime: e.startTime || '09:00', endTime: e.endTime || '10:00' };
  const one = daySlices({ ...f, end: f.start });
  const days = e.dates?.length ? e.dates.map(d => ({ ...one[0], date: d, spanFrom: e.dates[0], spanTo: e.dates.at(-1) })) : daySlices(f);   // v5.3 반복은 같은 묶음(series)으로
  await calendar.addSeries(uid, { title: e.title, scope: e.scope, kind: e.kind, client: e.client, room: e.room, vis: e.vis || '전사',
    who: e.who, people: e.people, detail: e.detail, gcal: false, days });
  return days.length > 1 ? `${days.length}일 일정으로 들어갔습니다.` : '캘린더근태 › 캘린더에서 볼 수 있습니다.';
}

/** 카드 버튼: run(입력) · edit(수정) · apply(수정 적용) · back(수정 취소) · cancel(취소) · formrun(빈칸 양식의 [입력] = 적용 + 입력) */
export async function action(mid, what) {
  const m = M.find(mid);
  const c = m?.card;
  if (!c || c.type !== 'entry' || m.demo || ['done', 'cancel', 'replaced'].includes(c.state)) return;
  c.err = '';
  if (what === 'cancel') { c.state = 'cancel'; M.save(); return; }
  if (what === 'formrun') {
    await action(mid, 'apply');
    if (c.state === 'edit') { M.save(); return; }          // 빠진 값이 남았으면 문구만(적은 값은 그대로)
    return action(mid, 'run');
  }
  if (what === 'back') { c.state = ''; delete c.draft; M.save(); return; }
  if (what === 'edit') {
    if (c.entry.type === 'todo' && !people) people = await get('/todo/assignees').catch(() => []);
    c.state = 'edit'; M.save(); return;
  }
  if (what === 'apply') {
    const next = readForm(mid, c.entry);
    const bad = checkEntry(next);
    if (bad) { c.err = bad; c.draft = next; return; }      // 고친 값은 그대로 두고 문구만
    c.entry = next; c.state = ''; delete c.draft; M.save(); return;
  }
  if (what === 'run') {
    const bad = checkEntry(c.entry);
    if (bad) { c.err = bad + ' [수정]으로 고쳐 주세요.'; M.save(); return; }
    c.state = 'saving'; globalThis.dispatchEvent(new Event('wh:render'));
    try {
      c.note = await save(c.entry);
      c.state = 'done';
    } catch (e) {
      if (e.status === 401) throw e;
      c.state = ''; c.err = e.message || '저장하지 못했습니다.';
    }
    M.save();
  }
}

// 수정 중 입력한 값은 바로 초안(c.draft)에 담아, 다른 메시지가 와서 화면을 다시 그려도 지워지지 않게 한다.
if (typeof document !== 'undefined') {
  const keep = ev => {
    const el = ev.target?.closest?.('[data-ef][data-mid]');
    const m = el && M.find(el.dataset.mid);
    if (!m || m.card?.type !== 'entry' || m.card.state !== 'edit') return;
    m.card.draft = readForm(el.dataset.mid, m.card.draft || m.card.entry);
  };
  document.addEventListener('input', keep);
  document.addEventListener('change', keep);
}