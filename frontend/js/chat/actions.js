/**
 * v5.3 my AI 확인 카드: 투두 완료 · 일정 삭제 · 휴가/연장 신청 취소 · 경비 확정(결재) · 업무 기록 · 일일 업무보고.
 * v5.4 투두 수정·삭제·완료 되돌리기 · 저장된 일정 수정 · 업무 기록 수정·삭제 · 경비 확정(대상·합계, [확정] 뒤 확정) · 결재 승인·반려 · 재고 입고·불출.
 * 서버(propose_action · /me/actions/preview)는 카드만 만든다. 저장·삭제·취소는 사용자가 [실행](업무 기록은 [저장])을 누르거나
 * 채팅으로 '네'라고 답한 뒤에만 기존 API 로 한다. '취소'·'아니오'면 아무것도 바꾸지 않는다.
 * v5.5 투두·일정 수정 카드(form)는 고른 대상의 입력 양식을 함께 보여 준다: 말로 준 새 값이 미리 채워지고, 사용자가 양식에서 바로 고친다.
 *   투두 = 제목·기한·상세, 일정 = 제목·날짜·종일·시작·종료(여러 날 일정은 제목만). 바뀐 칸만 보낸다.
 */
import { del, patch, post } from '../core/api.js';
import { chip, esc } from '../core/util.js';
import { TIMES } from './entry.js';
import * as M from './messages.js';

/** 받침이 있으면 '을', 없으면 '를': 업무 기록을 · 일일 업무보고를 */
function josa(w) {
  const c = String(w || '').trim().slice(-1).charCodeAt(0);
  return c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 ? '을' : '를';
}

const RUN_LABEL = { worklog: '저장', daily_report: '저장', expense_close: '경비 내역으로 확정', expense_delete: '빼기', approval_ok: '승인', approval_reject: '반려' };

export function show(a) {
  return M.card({ type: 'action', ...a, pick: a.pick ?? null, state: '' });
}

/** v5.5 수정 양식 값: 고른 대상이 바뀌면 그 대상의 현재 값(+ 말로 준 새 값)에서 다시 시작한다 */
function vals(c) {
  const it = c.items?.[c.pick ?? -1];
  if (!it) return null;
  if (c.vals && c.valsFor === c.pick) return c.vals;
  const cur = it.cur || {}, p = it.patch || {};
  c.vals = c.kind === 'todo_edit'
    ? { title: p.title ?? cur.title ?? '', due: p.due ?? cur.due ?? '', detail: cur.detail ?? '' }
    : { title: p.title ?? cur.title ?? '', date: cur.date || '', allDay: p.time ? false : !!cur.allDay,
        time: p.time ?? (cur.time || '09:00'), end: p.end ?? (cur.end || '10:00') };
  c.valsFor = c.pick;
  return c.vals;
}

/** 양식 값 → (바뀐 칸만 담은 patch, 바뀐 것 한 줄, 오류) */
function diff(c) {
  const it = c.items[c.pick], cur = it.cur || {}, v = vals(c), p = {}, said = [];
  const title = String(v.title || '').trim();
  if (!title) return { err: '제목을 입력하세요.' };
  if (title !== (cur.title || '')) { p.title = title; said.push(`제목 → ${title}`); }
  if (c.kind === 'todo_edit') {
    if ((v.due || '') !== (cur.due || '')) { p.due = v.due || ''; said.push(`기한 → ${v.due || '없음'}`); }
    if (String(v.detail || '').trim() !== (cur.detail || '')) { p.detail = String(v.detail || '').trim(); said.push('상세 고침'); }
  } else if (!it.series) {
    if (!v.date) return { err: '날짜를 고르세요.' };
    if (v.date !== cur.date) { p.date = v.date; said.push(`날짜 → ${v.date}`); }
    if (v.allDay) { if (!cur.allDay) { p.allDay = true; said.push('종일'); } }
    else {
      if (v.end <= v.time) return { err: '종료 시각은 시작 시각보다 뒤여야 합니다.' };
      if (cur.allDay || v.time !== cur.time || v.end !== cur.end) { p.time = v.time; p.end = v.end; said.push(`${v.time}~${v.end}`); }
    }
  }
  if (!said.length) return { err: '바꿀 값을 양식에 적어 주세요.' };
  return { patch: p, after: said.join(' · ') };
}

function formHtml(m) {
  const c = m.card, id = esc(m.id), it = c.items?.[c.pick ?? -1];
  if (!it) return (c.items?.length || 0) > 1 ? '<div class="small muted mt">대상을 고르면 고칠 값을 적는 양식이 열립니다.</div>' : '';
  if (it.blocked) return '';
  const v = vals(c), fid = k => `af-${id}-${k}`;
  const f = (k, label, inner) => `<div class="en-f"><label class="lbl" for="${fid(k)}">${label}</label>${inner}</div>`;
  const attr = k => `id="${fid(k)}" data-actv="${k}" data-mid="${id}"`;
  const opts = cur => (TIMES.includes(cur) ? TIMES : [...TIMES, cur].sort()).map(t => `<option${t === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const title = f('title', '제목', `<input ${attr('title')} class="fld" maxlength="80" value="${esc(v.title)}">`);
  if (c.kind === 'todo_edit') {
    return `<div class="en-grid mt">${title}${f('due', '기한', `<input ${attr('due')} type="date" class="fld" value="${esc(v.due)}">`)}
      ${f('detail', '상세', `<textarea ${attr('detail')} class="fld" rows="2" maxlength="500">${esc(v.detail)}</textarea>`)}</div>`;
  }
  if (it.series) return `<div class="en-grid mt">${title}</div><div class="small muted">여러 날 일정은 제목만 고칩니다. 날짜·시각은 캘린더근태 화면에서 고쳐 주세요.</div>`;
  return `<div class="en-grid mt">${title}${f('date', '날짜', `<input ${attr('date')} type="date" class="fld" value="${esc(v.date)}">`)}
    ${f('allDay', '종일', `<label class="row" style="gap:.35rem;align-items:center"><input ${attr('allDay')} type="checkbox"${v.allDay ? ' checked' : ''}> 종일 일정</label>`)}
    ${f('time', '시작 시각', `<select ${attr('time')} class="sel"${v.allDay ? ' disabled' : ''}>${opts(v.time)}</select>`)}
    ${f('end', '종료 시각', `<select ${attr('end')} class="sel"${v.allDay ? ' disabled' : ''}>${opts(v.end)}</select>`)}</div>`;
}

/** /업무 내용 · /일보 [날짜] → 서버가 초안 카드를 만든다(저장 없음) */
export async function preview(kind, arg) {
  const r = await post('/me/actions/preview', { kind, text: arg, said: arg });
  if (r.action) return show(r.action);
  return M.bot(r.none || r.error || '카드를 만들지 못했습니다.');
}

export function cardHtml(m) {
  const c = m.card, id = esc(m.id), off = !!c.state || m.demo;
  const items = c.info ? (c.items || []).map(it => `<div class="small tabular">· ${esc(it.label)}</div>`).join('')
    + (c.total != null ? `<div class="small bold mt">합계 ${Number(c.total).toLocaleString('ko-KR')}원</div>` : '')
    : (c.items || []).map((it, i) => {
    const on = c.pick === i;
    return `<label class="row act-item" style="gap:.5rem;align-items:flex-start;padding:.25rem 0">
      <input type="radio" name="act-${id}" data-act="act-pick" data-mid="${id}" data-i="${i}"${on ? ' checked' : ''}${off || it.blocked ? ' disabled' : ''}>
      <span><span class="${it.blocked ? 'muted' : ''}">${esc(it.label)}</span>${it.sub ? ` <span class="small muted">· ${esc(it.sub)}</span>` : ''}${it.after && !c.form ? `<div class="small">→ <b>${esc(it.after)}</b></div>` : ''}${it.blocked ? `<div class="small muted">${esc(it.blocked)}</div>` : ''}</span></label>`;
  }).join('');
  const box = c.wk || c.textBox;
  const text = box ? `${c.textLabel ? `<div class="small muted mt">${esc(c.textLabel)}</div>` : ''}<textarea class="fld mt" rows="${c.kind === 'approval_reject' ? 2 : 8}" maxlength="4000" data-actf="text" data-mid="${id}" aria-label="${esc(c.textLabel || c.title + ' 내용')}"${off ? ' disabled' : ''} style="width:100%;font:inherit">${esc(c.text || '')}</textarea>` : '';
  const head = c.date ? ` · ${esc(c.date)}` : c.month ? ` · ${esc(c.month)}` : '';
  const form = c.form && !off ? `<div class="en">${formHtml(m)}</div>` : '';      // 등록 양식과 같은 칸 배치
  const btns = c.state === 'run' ? chip(c.wk ? '저장함' : c.kind === 'expense_close' ? '확정함' : '실행함', 'ok') : c.state === 'cancel' ? chip('취소함') : m.demo
    ? `<button class="btn btn-p" disabled>${RUN_LABEL[c.kind] || '실행'}</button><button class="btn" disabled>취소</button>`
    : `<button class="btn btn-p" data-act="act-do" data-do="run" data-mid="${id}">${RUN_LABEL[c.kind] || '실행'}</button><button class="btn" data-act="act-do" data-do="cancel" data-mid="${id}">취소</button>`;
  return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">my AI 확인 · ${esc(c.title)}${head} · ${c.state === 'run' ? '처리됨' : '아직 처리되지 않았습니다'}</div>
    ${c.note ? `<div class="small" style="line-height:1.5">${esc(c.note)}</div>` : ''}
    ${items ? `<div class="col mt">${items}</div>` : ''}${form}${text}
    ${c.err ? `<div class="small bad-t mt">⚠ ${esc(c.err)}</div>` : ''}
    <div class="row mt">${btns}</div></div>`;
}

export function pick(mid, i) {
  const m = M.find(mid);
  if (!m || m.card.state || m.card.items?.[i]?.blocked) return;
  m.card.pick = i; m.card.err = ''; delete m.card.vals;
  if (m.card.kind === 'worklog_edit' && m.card.items[i].text != null) m.card.text = m.card.items[i].text;   // 고를 때 그 기록 내용으로
  M.save();
}

/** 채팅 '취소'로 닫을 때 한 줄 설명(종류·대상) */
export function label(c) {
  const it = c.items?.[c.pick ?? -1] || (c.items?.length === 1 ? c.items[0] : null);
  return [c.title, c.date || c.month || '', it?.label || ''].filter(Boolean).join(' · ');
}

function done(m, line) { m.card.state = 'run'; m.card.err = ''; M.save(); return M.bot(line); }

/** [실행]/[취소] 또는 채팅의 '네'·'취소'. */
export async function act(mid, what, byChat = false) {
  const m = M.find(mid);
  if (!m || m.demo || m.card.state) return;
  const c = m.card;
  if (what !== 'run') { c.state = 'cancel'; M.save(); return byChat ? M.bot(`진행하지 않았습니다. ${label(c)}`) : undefined; }
  const it = c.items && !c.info ? c.items[c.pick] : null;
  if (c.items && !c.info && !it) { c.err = '대상을 먼저 고르세요.'; M.save(); return byChat ? M.bot('대상을 먼저 카드에서 골라 주세요.') : undefined; }
  if (it?.blocked) { c.err = it.blocked; M.save(); return; }
  try {
    if (c.kind === 'todo_done') { await post(`/todos/${it.id}/toggle`); return done(m, `완료로 바꿨습니다. ${it.label}`); }
    if (c.kind === 'event_delete') { await del(`/calendar/events/${it.id}`); return done(m, `일정을 지웠습니다. ${it.label}`); }
    if (c.kind === 'leave_cancel') { await post(`/leaves/${it.id}/cancel`); return done(m, `휴가 신청을 취소했습니다. ${it.label}`); }
    if (c.kind === 'ot_cancel') { await post(`/ot-requests/${it.id}/cancel`); return done(m, `연장 신청을 취소했습니다. ${it.label}`); }
    if (c.kind === 'todo_undone') { await post(`/todos/${it.id}/toggle`); return done(m, `완료를 되돌렸습니다. ${it.label}`); }
    if (c.kind === 'todo_delete') { await del(`/todos/${it.id}`); return done(m, `투두를 지웠습니다. ${it.label}`); }
    if ((c.kind === 'todo_edit' || c.kind === 'event_edit') && c.form) {      // v5.5 양식의 값(바뀐 칸만)
      const d = diff(c);
      if (d.err) { c.err = d.err; M.save(); return byChat ? M.bot(`${d.err} 카드 양식에서 고친 뒤 [실행]을 누르거나 다시 '네'라고 답해 주세요.`) : undefined; }
      await patch(c.kind === 'todo_edit' ? `/todos/${it.id}` : `/calendar/events/${it.id}`, d.patch);
      return done(m, `${c.kind === 'todo_edit' ? '투두' : '일정'}를 고쳤습니다. ${it.label} → ${d.after}`);
    }
    if (c.kind === 'todo_edit') { await patch(`/todos/${it.id}`, it.patch || {}); return done(m, `투두를 고쳤습니다. ${it.label} → ${it.after || ''}`.trim()); }
    if (c.kind === 'event_edit') { await patch(`/calendar/events/${it.id}`, it.patch || {}); return done(m, `일정을 고쳤습니다. ${it.label} → ${it.after || ''}`.trim()); }
    if (c.kind === 'worklog_delete') { await del(`/worklogs/${it.id}`); return done(m, `기록을 지웠습니다. ${it.label}`); }
    if (c.kind === 'worklog_edit') {
      const text = String(c.text || '').trim();
      if (!text) { c.err = '내용을 적어 주세요.'; M.save(); return; }
      await patch(`/worklogs/${it.id}`, { text }); return done(m, `기록을 고쳤습니다. ${it.label}`);
    }
    if (c.kind === 'approval_ok' || c.kind === 'approval_reject') {
      const ok = c.kind === 'approval_ok', note = String(c.text || '').trim();
      if (!ok && !note) { c.err = '반려 사유를 적어 주세요.'; M.save(); return byChat ? M.bot('반려 사유를 카드에 적은 뒤 [반려]를 눌러 주세요.') : undefined; }
      await post(`/approvals/${it.id}/decide`, { ok, note }); return done(m, `${ok ? '승인' : '반려'}했습니다. ${it.label}`);
    }
    if (c.kind === 'expense_delete') { await del(`/expenses/${it.id}`); return done(m, `경비에서 뺐습니다. ${it.label}`); }
    if (c.kind === 'stock_in' || c.kind === 'stock_out') { await post('/stock/moves', it.patch); return done(m, `${it.label} 처리했습니다.`); }
    if (c.kind === 'expense_close') {                       // v5.4 카드에서 그달 체크된 건·합계를 보고 [확정](또는 '네') 뒤에만 확정
      await post('/expenses/months', { month: c.month });
      return done(m, `${+c.month.slice(5)}월 경비 ${c.items?.length || 0}건, ${Number(c.total || 0).toLocaleString('ko-KR')}원을 경비 내역으로 확정했습니다.`);
    }
    if (c.wk) {
      const text = String(c.text || '').trim();
      if (!text) { c.err = '내용을 적어 주세요.'; M.save(); return; }
      await post('/worklogs', { date: c.date, kind: c.wk, text });
      return done(m, `${c.title}${josa(c.title)} 저장했습니다(${c.date}).`);
    }
  } catch (e) {
    if (e.status === 401) throw e;
    c.err = e.message || '처리하지 못했습니다.'; M.save();
    if (byChat) M.bot('⚠ ' + c.err);
  }
}

// 업무 기록 내용을 고치면 바로 카드에 담는다(다시 그려도 지워지지 않게)
if (typeof document !== 'undefined') {
  document.addEventListener('input', ev => {
    const el = ev.target?.closest?.('[data-actf][data-mid]');
    const m = el && M.find(el.dataset.mid);
    if (!m || m.card?.type !== 'action' || m.card.state) return;
    m.card.text = el.value; M.save();
  });
  const keep = ev => {                                    // v5.5 수정 양식 값
    const el = ev.target?.closest?.('[data-actv][data-mid]');
    const m = el && M.find(el.dataset.mid);
    if (!m || m.card?.type !== 'action' || m.card.state || !vals(m.card)) return;
    const k = el.dataset.actv;
    m.card.vals[k] = el.type === 'checkbox' ? el.checked : el.value;
    m.card.err = '';
    M.save();
    if (k === 'allDay' && ev.type === 'change') globalThis.dispatchEvent(new Event('wh:render'));   // 종일이면 시각 칸을 잠근다
  };
  document.addEventListener('input', keep);
  document.addEventListener('change', keep);
}
