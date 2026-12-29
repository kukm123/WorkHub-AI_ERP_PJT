/**
 * 전자결재 문서 렌더: 결재 도장(결재선), 항목표, 배정표, 결재·반려·회수 버튼(docHTML 860행).
 * 결재 버튼은 지금 내 차례일 때만, 회수는 기안자가 결재 중일 때만 보인다(차단은 서버가 한다).
 * PJT 화면 공통 금액 표기도 여기 둔다: won(원 단위 쉼표 · 등록·수행·완료) · kwon(만원 줄임 · 대시보드 요약 칸만).
 * v5.6 총비용(내부 인건비 포함)과 실제 집행 비용(총비용 − 내부 인건비, 제경비 포함)을 같이 보여 준다.
 * 구현 시점: Phase 5
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';

/** 금액 줄임 표기: 2.14억원 · 6,500만원 · 9,000원 */
export function kwon(n) {
  n = Math.round(+n || 0);
  const a = Math.abs(n);
  if (a >= 1e8) return (n / 1e8).toFixed(2).replace(/\.?0+$/, '') + '억원';
  if (a >= 1e4) return Math.trunc(n / 1e4).toLocaleString('ko-KR') + '만원';
  return n.toLocaleString('ko-KR') + '원';
}
/** 금액 원 단위 표기: 2,500,000원 */
export const won = n => Math.round(+n || 0).toLocaleString('ko-KR') + '원';
/** M/M 표기: 소수 둘째 자리까지(0.25 → 0.25). 서버 budget.mm_text 와 같다. */
export const mmText = v => (Math.round((+v || 0) * 100 + 1e-9) / 100).toFixed(2);
/** 결의서 '실제 집행 비용' 줄(서버 approval_service.cash_text 와 같은 글) */
export const cashText = (total, labor) => `${won(total - labor)} (총비용 ${won(total)} − 내부 인건비 ${won(labor)} · 제경비 포함)`;
const AUTO_KEYS = ['labor', 'out', 'mat', 'etc', 'ovh'];
/** 예전에 상신된 예산 결의서도 같은 표기로: 실제 집행 비용 줄을 넣고, 인건비 산정 표의 M/M 을 둘째 자리로 다시 적는다. */
function regView(d) {
  const p = d.payload;
  if (d.kind !== 'reg' || !p) return d;
  let fields = d.fields || [];
  if (p.amounts && !fields.some(f => f[0] === '실제 집행 비용')) {
    const total = AUTO_KEYS.reduce((s, k) => s + (+p.amounts[k] || 0), 0), i = fields.findIndex(f => f[0] === '결의 금액');
    if (i >= 0) fields = [...fields.slice(0, i + 1), ['실제 집행 비용', cashText(total, +p.amounts.labor || 0)], ...fields.slice(i + 1)];
  }
  let table3 = d.table3;
  const ppl = p.people || [];
  if (table3?.rows && ppl.length && p.months && (table3.head || [])[5] === 'M/M') {
    table3 = { ...table3, rows: table3.rows.map((r, i) => (i < ppl.length && ppl[i].rate != null ? r.map((c, j) => (j === 5 ? mmText(ppl[i].rate * p.months) : c)) : r)) };
  }
  return { ...d, fields, table3 };
}
/** 쉼표를 넣어 다시 그리되 커서는 같은 숫자 뒤에 둔다. 읽은 원 단위 정수(빈칸이면 '')를 돌려준다. */
export function commaInput(el) {
  const caret = el.selectionStart ?? el.value.length;
  const before = el.value.slice(0, caret).replace(/\D/g, '').length;
  const digits = el.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 13);
  const shown = digits ? (+digits).toLocaleString('ko-KR') : '';
  if (el.value !== shown) {
    el.value = shown;
    let pos = 0, seen = 0;
    while (pos < shown.length && seen < before) { if (/\d/.test(shown[pos])) seen++; pos++; }
    try { el.setSelectionRange(pos, pos); } catch { /* 포커스 없음 */ }
  }
  return digits ? +digits : '';
}
export const docTone = st => (st === '승인' ? 'ok' : st === '반려' ? 'bad' : st === '결재 중' ? 'warn' : '');
const stepCol = st => (st === '승인' || st === '상신' ? 'var(--accent)' : st === '반려' ? 'var(--bad)' : 'var(--muted)');

const tblHtml = t => `${t.title ? `<div class="small bold mt">${esc(t.title)}</div>` : ''}<div class="tscroll"><table class="dtbl dt" style="margin-top:.35rem"><thead><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>
  <tbody>${t.rows.map(r => `<tr>${r.map((c, i) => `<td class="${i ? 'num' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

/** d: 서버 문서(또는 미리보기용 초안). table·table2·table3 = { title?, head, rows } (예산 배분 · 구매 · 인건비 산정). opts.note 반려 사유 입력값, opts.preview 초안 여부, opts.editor 결재선 편집 HTML(결재 칸 바로 아래에 넣음) */
export function docHtml(d, opts = {}) {
  d = regView(d);
  const uid = S.user?.id;
  const pend = (d.line || []).find(s => s.status === '대기');
  const live = d.status === '결재 중' && !opts.preview;
  const stamps = (d.line || []).map(s => `<div class="stamp"><div class="stamp-h">${esc(s.role)}</div><div class="stamp-b"><div class="bold">${esc(s.name || s.uid)}</div>
      <div class="small bold" style="color:${stepCol(s.status)}">${esc(s.status)}${s.at ? ' ' + esc(String(s.at).slice(5, 16).replace('T', ' ')) : ''}</div>${s.note ? `<div class="small muted">${esc(s.note)}</div>` : ''}</div></div>`).join('');
  const rows = (d.fields || []).map(f => `<tr><th class="nw">${esc(f[0])}</th><td>${esc(f[1])}</td></tr>`).join('');
  const tb = [d.table, d.table2, d.table3].filter(Boolean).map(tblHtml).join('');
  let acts = '';
  const solo = S.user?.role === 'owner' && pend && pend.uid !== uid;     // 수퍼관리자 전결(v4.67): 차례와 무관하게 남은 단계 일괄 승인·반려
  if (live && pend && (pend.uid === uid || solo)) {
    acts += `<button class="btn btn-p" data-act="doc-ok" data-id="${esc(d.id)}" ${solo ? `data-confirm="수퍼관리자 전결로 남은 결재 단계(${esc(pend.name || pend.uid)} 등)를 모두 승인할까요?"` : ''}>${solo ? '전결 승인' : esc(pend.role) + ' 승인'}</button>
      <input id="doc-note-${esc(d.id)}" class="fld" style="max-width:16rem" placeholder="반려 사유(반려 시 필수)" aria-label="반려 사유" value="${esc(opts.note || '')}">
      <button class="btn btn-d" data-act="doc-no" data-id="${esc(d.id)}">반려</button>`;
  }
  if (live && d.drafter === uid) acts += `<button class="btn" data-act="doc-recall" data-id="${esc(d.id)}" data-confirm="결재 중인 문서를 회수할까요? 회수하면 다시 상신해야 합니다.">회수</button>`;
  const waiting = live && pend && pend.uid !== uid && !solo ? `<div class="small muted mt">현재 결재자: ${esc(pend.name || pend.uid)}(${esc(pend.role)}) · 결재자가 로그인해 [승인]해야 다음 단계로 넘어갑니다.</div>` : '';
  return `<div class="doc"><div class="row" style="align-items:flex-start"><div class="grow"><div class="small muted">전자결재</div>
      <div class="bold" style="font-size:1.1rem">${esc(d.kind_name || (d.kind === 'reg' ? '예산 결의서' : '프로젝트 완료 보고서'))}</div>
      <div class="small muted">문서번호 ${esc(d.no || '(상신 시 부여)')} · 기안 ${esc(String(d.at || '').slice(0, 10) || '-')} · 기안자 ${esc(d.drafter_name || S.user?.name || '')}</div></div>
      <span class="chip ${docTone(d.status)}">${esc(d.status)}</span></div>
    <div class="stamps">${stamps}</div>${opts.editor || ''}${(d.notify || []).length ? `<div class="small mb">통보(결재 없이 열람): <b>${d.notify.map(n => esc(n.name || n.uid)).join(', ')}</b></div>` : ''}<div style="overflow-x:auto;max-width:100%"><table class="dtbl"><tbody>${rows}</tbody></table></div>${tb}
    ${acts ? `<div class="row mt">${acts}</div>` : ''}${waiting}</div>`;
}

/** 결재 문서함 표 */
export function inboxTable(list, sel) {
  if (!list.length) return '<div class="muted small">문서가 없습니다.</div>';
  return `<div class="tscroll"><table class="dtbl"><thead><tr><th>문서번호</th><th>제목</th><th>기안자</th><th>상태</th><th>현재 결재자</th><th class="ib-act"></th></tr></thead><tbody>${list.map(d => {
    const p = d.line.find(s => s.status === '대기');
    const btns = `<button class="btn" data-act="doc-open" data-id="${esc(d.id)}" aria-pressed="${sel === d.id}">${sel === d.id ? '닫기' : '열기'}</button>${d.pid ? ` <button class="btn" data-act="page" data-id="pjt" data-pid="${esc(d.pid)}">PJT 방</button>` : ''}`;
    return `<tr class="${sel === d.id ? 'sel' : ''}"><td class="nw">${esc(d.no)}</td><td class="ttl">${esc(d.title)}<div class="ib-in">${btns}</div></td><td class="nw">${esc(d.drafter_name)}</td>
      <td><span class="chip ${docTone(d.status)}">${esc(d.status)}</span></td><td class="nw">${d.status === '결재 중' && p ? `${esc(p.name)}(${esc(p.role)})` : '-'}</td>
      <td class="nw ib-act">${btns}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

/** 결재 버튼 공통 처리. 처리했으면 true(서버 재조회 필요). */
export async function docAct(name, el, post, toast) {
  const id = el.dataset.id;
  if (name === 'doc-ok') {
    const d = await post(`/approvals/${id}/decide`, { ok: true });
    toast(d.status === '승인' ? (d.kind === 'reg' ? '최종 승인되었습니다. 프로젝트 방이 개설되었습니다.' : '최종 승인되었습니다. 프로젝트가 완료·보관되었습니다.') : '승인했습니다. 다음 결재자에게 넘어갑니다.');
    return true;
  }
  if (name === 'doc-no') {
    const note = document.getElementById('doc-note-' + id)?.value.trim() || '';
    if (!note) { toast('반려 사유를 입력하세요.'); document.getElementById('doc-note-' + id)?.focus(); return 'noop'; }
    await post(`/approvals/${id}/decide`, { ok: false, note });
    toast('반려했습니다.');
    return true;
  }
  if (name === 'doc-recall') { await post(`/approvals/${id}/recall`); toast('회수했습니다.'); return true; }
  return false;
}
