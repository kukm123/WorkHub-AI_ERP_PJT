/**
 * v5.3 my AI 확인 카드: 투두 완료 · 일정 삭제 · 휴가/연장 신청 취소 · 경비 확정(결재) · 업무 기록 · 일일 업무보고.
 * 서버(propose_action · /me/actions/preview)는 카드만 만든다. 저장·삭제·취소는 사용자가 [실행](업무 기록은 [저장])을 누르거나
 * 채팅으로 '네'라고 답한 뒤에만 기존 API 로 한다. '취소'·'아니오'면 아무것도 바꾸지 않는다.
 */
import { del, post } from '../core/api.js';
import { chip, esc } from '../core/util.js';
import * as M from './messages.js';
import * as expense from './expense.js';

const RUN_LABEL = { worklog: '저장', daily_report: '저장', expense_close: '목록 열기' };

export function show(a) {
  return M.card({ type: 'action', ...a, pick: a.pick ?? null, state: '' });
}

/** /업무 내용 · /일보 [날짜] → 서버가 초안 카드를 만든다(저장 없음) */
export async function preview(kind, arg) {
  const r = await post('/me/actions/preview', { kind, text: arg, said: arg });
  if (r.action) return show(r.action);
  return M.bot(r.none || r.error || '카드를 만들지 못했습니다.');
}

export function cardHtml(m) {
  const c = m.card, id = esc(m.id), off = !!c.state || m.demo;
  const items = (c.items || []).map((it, i) => {
    const on = c.pick === i;
    return `<label class="row act-item" style="gap:.5rem;align-items:flex-start;padding:.25rem 0">
      <input type="radio" name="act-${id}" data-act="act-pick" data-mid="${id}" data-i="${i}"${on ? ' checked' : ''}${off || it.blocked ? ' disabled' : ''}>
      <span><span class="${it.blocked ? 'muted' : ''}">${esc(it.label)}</span>${it.sub ? ` <span class="small muted">· ${esc(it.sub)}</span>` : ''}${it.blocked ? `<div class="small muted">${esc(it.blocked)}</div>` : ''}</span></label>`;
  }).join('');
  const text = c.wk ? `<textarea class="fld mt" rows="8" maxlength="4000" data-actf="text" data-mid="${id}" aria-label="${esc(c.title)} 내용"${off ? ' disabled' : ''} style="width:100%;font:inherit">${esc(c.text || '')}</textarea>` : '';
  const head = c.date ? ` · ${esc(c.date)}` : c.month ? ` · ${esc(c.month)}` : '';
  const btns = c.state === 'run' ? chip(c.wk ? '저장함' : '실행함', 'ok') : c.state === 'cancel' ? chip('취소함') : m.demo
    ? `<button class="btn btn-p" disabled>${RUN_LABEL[c.kind] || '실행'}</button><button class="btn" disabled>취소</button>`
    : `<button class="btn btn-p" data-act="act-do" data-do="run" data-mid="${id}">${RUN_LABEL[c.kind] || '실행'}</button><button class="btn" data-act="act-do" data-do="cancel" data-mid="${id}">취소</button>`;
  return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">my AI 확인 · ${esc(c.title)}${head} · ${c.state === 'run' ? '처리됨' : '아직 처리되지 않았습니다'}</div>
    ${c.note ? `<div class="small" style="line-height:1.5">${esc(c.note)}</div>` : ''}
    ${items ? `<div class="col mt">${items}</div>` : ''}${text}
    ${c.err ? `<div class="small bad-t mt">⚠ ${esc(c.err)}</div>` : ''}
    <div class="row mt">${btns}</div></div>`;
}

export function pick(mid, i) {
  const m = M.find(mid);
  if (!m || m.card.state || m.card.items?.[i]?.blocked) return;
  m.card.pick = i; m.card.err = ''; M.save();
}

function done(m, line) { m.card.state = 'run'; m.card.err = ''; M.save(); return M.bot(line); }

/** [실행]/[취소] 또는 채팅의 '네'·'취소'. */
export async function act(mid, what, byChat = false) {
  const m = M.find(mid);
  if (!m || m.demo || m.card.state) return;
  const c = m.card;
  if (what !== 'run') { c.state = 'cancel'; M.save(); return byChat ? M.bot('진행하지 않았습니다.') : undefined; }
  const it = c.items ? c.items[c.pick] : null;
  if (c.items && !it) { c.err = '대상을 먼저 고르세요.'; M.save(); return byChat ? M.bot('대상을 먼저 카드에서 골라 주세요.') : undefined; }
  if (it?.blocked) { c.err = it.blocked; M.save(); return; }
  try {
    if (c.kind === 'todo_done') { await post(`/todos/${it.id}/toggle`); return done(m, `완료로 바꿨습니다. ${it.label}`); }
    if (c.kind === 'event_delete') { await del(`/calendar/events/${it.id}`); return done(m, `일정을 지웠습니다. ${it.label}`); }
    if (c.kind === 'leave_cancel') { await post(`/leaves/${it.id}/cancel`); return done(m, `휴가 신청을 취소했습니다. ${it.label}`); }
    if (c.kind === 'ot_cancel') { await post(`/ot-requests/${it.id}/cancel`); return done(m, `연장 신청을 취소했습니다. ${it.label}`); }
    if (c.kind === 'expense_close') {                       // 확정은 경비 목록의 체크·[확정]에서(여기서는 열기만)
      c.state = 'run'; M.save();
      return expense.showMonth(`${c.month}-01`);
    }
    if (c.wk) {
      const text = String(c.text || '').trim();
      if (!text) { c.err = '내용을 적어 주세요.'; M.save(); return; }
      await post('/worklogs', { date: c.date, kind: c.wk, text });
      return done(m, `${c.title}을(를) 저장했습니다(${c.date}).`);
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
}
