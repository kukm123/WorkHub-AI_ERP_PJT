/**
 * PJT완료: 완료 조건 점검(4항목) · 산출물 확인 · 강제 완료 사유(5자 이상) · 예산 정산표 · 투입 인력 해제 → 완료 보고 상신(PM).
 * 결재(팀장 검토 → 재무 결재)가 끝나면 잔여 예산 반납·인력 해제·방은 읽기 전용으로 보관된다. 아래 보관함에서 열람.
 * 구현 시점: Phase 5
 */
import { esc, pjtTitle } from '../core/util.js';
import { get, post } from '../core/api.js';
import { toast } from '../core/toast.js';
import { docAct, docHtml, mmText, won } from '../modal/approval-doc.js';
import { S } from '../core/state.js';
import { closeAll, lineAct, lineHtml, pickerInput } from '../modal/org-picker.js';

let list = [], sel = null, info = null, doc = null, form = {}, people = [], orgs = [], line = null;      // form[pid] = { deliv:[bool,bool], force:'' }

export function reset() { sel = null; form = {}; line = null; closeAll(); }

export async function load() {
  list = await get('/projects');
  const open = list.filter(p => !p.closed);
  if (!open.some(p => p.id === sel)) sel = (open.find(p => p.my_role === 'PM') || open[0])?.id || null;
  info = sel ? await get(`/projects/${sel}/close-check`) : null;
  doc = info?.live_doc ? await get(`/approvals/${info.live_doc}`) : null;
  if (!people.length) [people, orgs] = await Promise.all([get('/projects/people'), get('/projects/orgs')]);
  if (!line) { const sg = await get('/approvals/line'); line = { approvers: sg.approvers.map(x => x.uid), notify: sg.notify.map(x => x.uid) }; }   // 추천 결재선
}

const st = () => (form[sel] = form[sel] || { deliv: info.deliverables.map(() => false), force: '' });
const readyErr = () => {
  const s = st(), e = [];
  if (!s.deliv.every(Boolean)) e.push('산출물 제출 확인을 모두 체크하세요.');
  if (!info.all_ok && s.force.trim().length < info.force_min) e.push(`완료 조건 미충족: 강제 완료 사유를 ${info.force_min}자 이상 입력하세요.`);
  if (!info.is_pm) e.push('완료 보고는 이 프로젝트의 PM만 상신할 수 있습니다.');
  if (!line?.approvers.length && S.user?.role !== 'owner') e.push('결재선: 결재자를 한 명 이상 지정하세요.');   // 수퍼관리자는 결재자 없이 단독 확정(v4.67)
  return e;
};

function body() {
  const open = list.filter(p => !p.closed);
  if (!sel || !info) return '<div class="pane muted">진행 중인 프로젝트가 없습니다.</div>';
  const s = st(), lock = doc ? 'disabled' : '';
  const pick = `<label class="lbl" for="cl-sel">완료 처리할 프로젝트</label><select id="cl-sel" class="sel mb" style="width:100%" data-csel="1">${open.map(p => `<option value="${esc(p.id)}" ${p.id === sel ? 'selected' : ''}>${esc(p.code)} ${p.kind ? `[${esc(p.kind)}] ` : ''}${esc(p.name)} · ${esc(p.my_role || '열람')}</option>`).join('')}</select>`;
  const chk = info.checks.map(c => `<div class="row" style="justify-content:space-between"><span class="small">${esc(c.label)}</span><span class="row"><span class="small muted num">${esc(c.detail)}</span><span class="chip ${c.ok ? 'ok' : 'warn'}">${c.ok ? '충족' : '미충족'}</span></span></div>`).join('');
  const dv = info.deliverables.map((n, i) => `<div class="row"><input type="checkbox" id="cd-${i}" data-cdeliv="${i}" ${s.deliv[i] ? 'checked' : ''} ${lock}><label for="cd-${i}" class="small">${esc(n)}</label></div>`).join('');
  const force = info.all_ok ? '' : `<div class="mt"><label class="lbl" for="cl-force">조건 미충족 상태로 완료하는 사유 (${info.force_min}자 이상, 결재 문서에 기록됩니다)</label><textarea id="cl-force" class="fld" rows="2" data-cforce="1" maxlength="300" ${lock}>${esc(s.force)}</textarea></div>`;
  const t = info.total;
  const cs = info.cost;
  const cost = cs ? `<div class="cost-box small num"><div class="row" style="justify-content:space-between"><span>총비용 <span class="muted">내부 인건비 ${won(cs.labor)} 포함</span></span><b>${won(cs.total)}</b></div>
    <div class="row" style="justify-content:space-between"><span>실제 집행 비용(계획) <span class="muted">총비용 − 내부 인건비 · 제경비 포함</span></span><b>${won(cs.cash)}</b></div>
    <div class="row" style="justify-content:space-between"><span>실제 집행 사용 <span class="muted">사용 합계 − 인건비 정산분</span></span><b>${won(cs.cash_spent)}</b></div></div>` : '';
  const tbl = `${cost}<div class="tscroll"><table class="dtbl cardy"><thead><tr><th>항목</th><th>배분(결의)</th><th>배정</th><th>사용</th><th>사용률</th><th>잔여(반납)</th></tr></thead><tbody>${info.budget.map(b => `<tr><td>${esc(b.name)}</td><td class="num">${b.share}%</td><td class="num">${won(b.alloc)}</td><td class="num">${won(b.spent)}</td><td class="num">${b.pct}%</td><td class="num">${won(b.left)}</td></tr>`).join('')}
    <tr><th>합계</th><td class="num">100%</td><td class="num">${won(t.alloc)}</td><td class="num">${won(t.spent)}</td><td class="num">${t.alloc ? Math.round(t.spent / t.alloc * 1000) / 10 : 0}%</td><td class="num"><b>${won(t.left)}</b></td></tr></tbody></table></div>`;
  const pu = info.purchases;
  const purTbl = pu.rows.length || pu.extra.length ? `<div class="tscroll"><table class="dtbl cardy"><thead><tr><th>품목</th><th>수량(계획/실제)</th><th>계획 금액</th><th>실제 금액</th><th>차이</th><th>상태</th></tr></thead><tbody>
    ${pu.rows.map(r => `<tr><td>${esc(r.item)}</td><td class="num">${r.qty} / ${r.actual_qty}</td><td class="num">${won(r.plan_amt)}</td><td class="num">${won(r.actual)}</td><td class="num">${won(r.diff)}</td><td><span class="chip ${r.status === '입고 완료' ? 'ok' : r.status === '미발주' ? 'bad' : 'warn'}">${esc(r.status)}</span></td></tr>`).join('')}
    ${pu.extra.map(x => `<tr><td>${esc(x.item)} <span class="chip">계획 외</span></td><td class="num">- / ${x.qty}</td><td class="num">-</td><td class="num">${won(x.amount)}</td><td class="num">${won(-x.amount)}</td><td><span class="chip">${esc(x.status)}</span></td></tr>`).join('')}
    <tr><th>합계</th><td></td><td class="num">${won(pu.plan_total)}</td><td class="num">${won(pu.actual_total + pu.extra_total)}</td><td class="num"><b>${won(pu.plan_total - pu.actual_total - pu.extra_total)}</b></td><td></td></tr></tbody></table></div>`
    : '<div class="small muted">등록된 구매 계획과 승인된 발주가 없습니다.</div>';
  const e = readyErr();
  const submit = doc ? docHtml(doc) : `<div><button id="close-submit" class="btn btn-p" data-act="close-submit" ${e.length ? 'disabled' : ''}>완료 보고 상신</button>
    <div id="close-err" class="small mt" style="color:var(--bad)">${e.map(esc).join('<br>')}</div>
    <div class="small muted mt">산출물 확인과 완료 조건(또는 강제 완료 사유)이 채워지면 상신할 수 있습니다.</div></div>`;
  const lineBox = doc ? '' : `<div class="bold mb">결재선</div>${lineHtml(line, { people, orgs, drafterId: S.user.id, prefix: 'cl' })}<div class="mb2"></div>`;
  return `<div class="grid">
    <section class="pane">${pick}<div class="bold mb">1. 완료 조건 점검</div>${chk}<div class="bold mt mb">2. 산출물</div>${dv}${force}</section>
    <section class="pane"><div class="bold mb">3. 예산 정산 <span class="small muted">(잔여 예산은 반납 처리)</span></div>${tbl}
      <div class="small muted mt">인건비 '사용'에는 투입 인력의 실제 투입 M/M × 기준 월 투입금이 정산일 기준으로 포함됩니다${info.labor.settle ? ` (원장 추가 예정 ${won(info.labor.settle)})` : ''}. 정산 기준일은 완료 보고를 상신한 날이며, 결재가 끝나면 이 숫자 그대로 확정됩니다.</div>
      <div class="bold mt mb">4. 구매/매입품 결산 <span class="small muted">(계획 대비 실제 · 승인·입고 기준)</span></div>${purTbl}
      <div class="bold mt mb">5. 투입 인력 해제</div><div class="tscroll"><table class="dtbl cardy"><thead><tr><th>이름</th><th>역할</th><th>등급</th><th>기준 월 투입금</th><th>투입율</th><th>M/M</th><th>인건비</th></tr></thead><tbody>
        ${info.roster.map(r => `<tr><td>${esc(r.name)}</td><td>${esc(r.role)}</td><td class="nw">${esc(r.grade)}${r.unknown ? '(미분류)' : ''}</td><td class="num">${won(r.monthly)}</td><td class="num">${Math.round(r.rate * 100)}%</td><td class="num">${mmText(r.mm)}</td><td class="num">${won(r.cost)}</td></tr>`).join('')}
        <tr><th>합계</th><td></td><td></td><td></td><td></td><td class="num">${mmText(info.mm)}</td><td class="num"><b>${won(info.labor.plan)}</b></td></tr></tbody></table></div>
      <div class="small mt">인건비 정산(투입 M/M, ${esc(info.settle_date)} 기준) ${won(info.labor.plan)} · 인건비 배정 ${won(info.labor.alloc)} · 인건비 사용 ${won(info.labor.spent)} ${info.labor.over ? '<span class="chip bad">배정 초과</span>' : ''}</div>
      <div class="small muted">인건비 = 기준 월 투입금 × 투입율 × 투입 개월(계획 종료일 기준, 완료 승인 시 승인일까지로 확정) · 완료 승인일에 방 참여가 종료되고 읽기 전용으로 남습니다.</div></section></div>
    <section class="pane"><div class="bold mb">6. 완료 보고 결재</div>${lineBox}${submit}</section>`;
}

export function html() {
  const done = list.filter(p => p.closed);
  const arch = done.length ? `<div class="tscroll"><table class="dtbl cardy"><thead><tr><th>프로젝트</th><th>기간</th><th>총 사용 / 배정</th><th>반납</th><th>구매 계획 / 실제</th><th>완료일</th><th></th></tr></thead><tbody>${done.map(p => `<tr><td>${esc(p.code)} ${pjtTitle(p)}</td>
    <td class="nw">${esc(p.period.start)} ~ ${esc(p.period.end)}</td><td class="num">${p.settle ? `${won(p.settle.spent)} / ${won(p.settle.alloc)}` : '-'}</td><td class="num">${p.settle ? won(p.settle.returned) : '-'}</td><td class="num">${p.settle?.purchases ? `${won(p.settle.purchases.plan)} / ${won(p.settle.purchases.actual + p.settle.purchases.extra)}` : '-'}</td>
    <td class="nw">${esc(p.settle?.at || '-')}</td><td><button class="btn" data-act="page" data-id="pjt" data-pid="${esc(p.id)}">열람(읽기 전용)</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="muted small">보관된 프로젝트가 없습니다.</div>';
  return `<div class="wrap"><div class="mb2"><div class="small muted">PJT완료</div><h1>프로젝트 완료 처리</h1>
    <p class="muted">완료 조건을 점검하고 예산을 정산한 뒤 완료 보고를 상신합니다. 승인되면 인력이 해제되고, 방은 읽기 전용으로 보관됩니다.</p></div>
    ${body()}<section class="pane"><div class="bold mb">완료 프로젝트 보관함</div>${arch}</section></div>`;
}

export async function act(a, el) {
  const r = await docAct(a, el, post, toast);
  if (r === 'noop') return false;
  if (r) return true;
  if (line && lineAct(a, el, line, 'cl')) return false;
  if (a === 'close-submit') {
    if (readyErr().length) return false;
    const s = st();
    const d = await post(`/projects/${sel}/close`, { deliv: s.deliv, force: info.all_ok ? '' : s.force.trim(), line: { approvers: [...line.approvers], notify: [...line.notify] } });
    toast(d.status === '승인' ? '완료 처리되었습니다.' : `완료 보고를 상신했습니다 (${d.no}).`);
    return true;
  }
  return false;
}

function refreshBtn() {
  const e = readyErr(), b = document.getElementById('close-submit'), m = document.getElementById('close-err');
  if (b) b.disabled = !!e.length;
  if (m) m.innerHTML = e.map(esc).join('<br>');
}
export function input(el) {
  if (pickerInput(el)) return 'rerender';
  if (el.dataset.cforce) { st().force = el.value; refreshBtn(); }
}
export function change(el) {
  if (el.dataset.csel) { sel = el.value; return 'reload'; }
  if (el.dataset.cdeliv !== undefined) { st().deliv[+el.dataset.cdeliv] = el.checked; refreshBtn(); }
}
