/**
 * v5.8 설정 › 관리 › 직원 › 계약서: 표준 근로계약서·프리랜서 계약서 목록, 작성(인사정보에서 미리 채움, 인사정보는 바꾸지 않음),
 * 교부·종료·변경 계약·작성 중 삭제, 외부 인력(계정 없음) 프리랜서의 외근 기록. 모든 저장은 확인 카드의 [확인] 뒤에만 한다.
 * 작성·교부·종료는 소유자·전사 관리자. 조직 관리자는 담당 조직 직원의 교부된 계약서를 보기만 한다(서버가 막는다).
 */
import { get, post, put } from '../../core/api.js';
import * as PV from '../../core/payView.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';

const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const LB = { hour: '시급', day: '일급', week: '주급', month: '월급', year: '년급' };
const FB = { hour: '시간 단위', day: '일 단위', week: '주 단위', month: '월 단위', lump: '건 단위 총액' };
let L = { rows: [], can: false, users: [], q: '' };
let E = null;          // 작성·수정 창: {id, kind, uid, ext, form, status, missing, ext_rows, xw}
let C = null;          // 확인 카드: {title, lines, ok, run: async () => 결과, after}

export async function load() {
  const r = await get('/contracts');
  L.rows = r.rows; L.can = r.can_edit;
  if (L.can && !L.users.length) L.users = (await get('/admin/users')).filter(u => u.status === 'active');
}
export function reset() { E = null; C = null; PV.PV.open = null; }

const per = r => `${r.start || '?'} ~ ${r.open_end ? '(정함 없음)' : r.end || '?'}`;
const amt = r => `${r.basis_name || '-'} ${r.amount != null ? PV.W(r.amount) : r.basis === 'hour' ? '(인사정보 시급)' : ''}${r.basis === 'year' && r.divisor > 12 ? ` · ${r.divisor}회` : ''}`;

function listHtml() {
  const q = L.q.trim();
  const rows = L.rows.filter(r => !q || r.who.includes(q) || r.kind_name.includes(q) || r.status.includes(q));
  const tr = rows.map(r => `<tr><td>${esc(r.who)}${r.external ? ' ' + chip('외부 인력') : ''}</td><td>${esc(r.kind_name)}${r.prev_id ? ' ' + chip('변경 계약') : ''}</td>
    <td class="nw">${esc(per(r))}</td><td>${esc(amt(r))}</td><td>${PV.stChip(r.status)}</td>
    <td class="ct-acts"><button class="btn tiny" data-act="pv-doc" data-id="${r.id}">보기</button>${r.status !== '작성 중' ? `<button class="btn tiny" data-act="pv-pay" data-${r.external ? 'cid' : 'uid'}="${esc(r.external ? r.id : r.uid)}">급여</button>` : ''}
     ${L.can ? (r.status === '작성 중' ? `<button class="btn tiny" data-act="ct-edit" data-id="${r.id}">고치기·교부</button>`
      : r.status !== '종료' && !r.next_id ? `<button class="btn tiny" data-act="ct-amend" data-id="${r.id}">변경 계약</button><button class="btn tiny btn-d" data-act="ct-end" data-id="${r.id}">종료</button>` : '')
      + (r.external && r.status !== '작성 중' ? `<button class="btn tiny" data-act="ct-edit" data-id="${r.id}" data-xw="1">외근 기록</button>` : '') : ''}</td></tr>`).join('');
  return `<div class="row mb ct-bar">${L.can ? '<button class="btn btn-p" data-act="ct-new" data-kind="labor">+ 표준 근로계약서</button><button class="btn" data-act="ct-new" data-kind="free">+ 프리랜서 계약서</button>' : `<span class="small muted">${chip('조회만')} 담당 조직 직원의 교부된 계약서만 봅니다.</span>`}
     <span class="grow"></span><input class="fld ct-q" data-ctq="1" placeholder="이름·종류·상태로 찾기" value="${esc(L.q)}" aria-label="계약서 찾기"></div>
    <div class="tscroll"><table class="dtbl cardy ct-tbl"><thead><tr><th>대상</th><th>종류</th><th>기간</th><th>기준·금액</th><th>상태</th><th></th></tr></thead>
    <tbody>${tr || '<tr><td colspan="6" class="muted">계약서가 없습니다.</td></tr>'}</tbody></table></div>
    <div class="small muted mt">교부한 계약서는 고치지 않습니다. 조건이 바뀌면 [변경 계약]으로 새 계약을 만들고, 새 시작일부터 새 조건을 씁니다. 본인 확인은 워크허브 안의 '내용 확인' 기록이며 법적 전자서명이 아닙니다.</div>`;
}

// ---------- 양식 ----------
const get_ = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
function set_(o, p, v) { const ks = p.split('.'); let x = o; for (const k of ks.slice(0, -1)) x = x[k] ||= {}; x[ks.at(-1)] = v; }
const fv = (p, lab, { type = 'text', ph = '', wide = false } = {}) => `<div class="${wide ? 'ct-wide' : ''}"><label class="lbl">${lab}</label><input class="fld" data-f="${p}" type="${type}" value="${esc(get_(E.form, p) ?? '')}" placeholder="${esc(ph)}"${type === 'number' ? ' data-t="num" min="0"' : ''}></div>`;
const fa = (p, lab, rows = 3) => `<div class="ct-wide"><label class="lbl">${lab}</label><textarea class="fld" data-f="${p}" rows="${rows}">${esc(get_(E.form, p) ?? '')}</textarea></div>`;
const fc = (p, lab) => `<label class="ct-chk"><input type="checkbox" data-f="${p}" data-t="bool" ${get_(E.form, p) ? 'checked' : ''}> ${lab}</label>`;
const fs = (p, lab, opts) => `<div><label class="lbl">${lab}</label><select class="sel fld" data-f="${p}">${Object.entries(opts).map(([k, n]) => `<option value="${k}" ${String(get_(E.form, p) ?? '') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`;

function party(p, t, keys) {
  const N = { name: p === 'employer' ? '사업체명' : '성명', ceo: '대표자', phone: '전화·연락처', addr: '주소' };
  return `<fieldset class="ct-fs"><legend>${t}</legend><div class="ct-g">${keys.map(k => fv(`${p}.${k}`, N[k], { wide: k === 'addr' })).join('')}</div></fieldset>`;
}

function yearHtml() {
  const p = E.form.pay || {};
  if (p.basis !== 'year') return '';
  const plan = (p.plan || []).map(x => `${x.month}:${x.parts}`).join(', ');
  return `<div class="ct-g ct-year"><div><label class="lbl">년급 분할 수(12~24)</label><input class="fld" type="number" min="12" max="24" data-f="pay.divisor" data-t="num" value="${esc(p.divisor ?? 12)}"></div>
    ${(p.divisor || 12) > 12 ? `<div><label class="lbl">12 초과분 지급 월:회분(합계 ${(p.divisor || 12) - 12}회분)</label><input class="fld" data-plan="1" value="${esc(E.planText ?? plan)}" placeholder="예: 6:1, 12:1"></div>
     ${fv('pay.note', '초과분 지급 방법', { ph: '예: 6월·12월 급여일에 함께 지급', wide: true })}` : ''}
    <div class="small muted ct-wide">기본은 12로 나눠 매월 1회분을 줍니다. 13·15 등으로 나누면 12를 넘는 회분을 몇 월에 줄지 적습니다(그달 급여에 더해 계산).</div></div>`;
}

function laborForm() {
  const f = E.form;
  const days = DOW.map((n, i) => `<label class="ct-chk"><input type="checkbox" data-wd="${i}" ${(f.work_days || []).includes(i) ? 'checked' : ''}> ${n}</label>`).join('');
  const extra = (f.extra?.items || []).map(x => `${x.name}:${x.amount}`).join(', ');
  return `${party('employer', '사업주', ['name', 'ceo', 'phone', 'addr'])}${party('worker', '근로자', ['name', 'phone', 'addr'])}
   <fieldset class="ct-fs"><legend>1~5. 기간·장소·업무·시간·근무일</legend><div class="ct-g">
    ${fc('period.open_end', '기간의 정함 없음(근로개시일만)')}${fv('period.start', '근로개시일', { type: 'date' })}${f.period?.open_end ? '' : fv('period.end', '종료일', { type: 'date' })}
    ${fv('org', '소속')}${fv('place', '근무 장소')}${fv('hire', '입사일', { type: 'date' })}${fv('job', '업무의 내용', { wide: true })}
    ${fv('hours.start', '시업', { type: 'time' })}${fv('hours.end', '종업', { type: 'time' })}${fv('hours.brk_from', '휴게 시작', { type: 'time' })}${fv('hours.brk_to', '휴게 끝', { type: 'time' })}
    <div class="ct-wide"><span class="lbl">근무 요일</span><div class="ct-days">${days}</div></div>
    ${fs('weekly_off', '주휴일', Object.fromEntries(DOW.map((n, i) => [String(i), n + '요일'])))}</div>
    ${f.regime ? `<div class="small muted">인사정보 근로제도: ${esc(f.regime)}(1일 ${Math.round((f.regime_daily_min || 0) / 6) / 10}시간). 계약서 시간은 급여 계산의 하루 소정에만 쓰고 근로제도는 바꾸지 않습니다.</div>` : ''}</fieldset>
   <fieldset class="ct-fs"><legend>6. 임금</legend><div class="ct-g">${fs('pay.basis', '임금 기준', { '': '고르세요', ...LB })}${fv('pay.amount', '금액(원)', { type: 'number', ph: f.pay?.basis === 'hour' ? '비우면 인사정보 시급' : '' })}</div>${yearHtml()}
    <div class="ct-g">${fc('bonus.on', '상여금 있음')}${f.bonus?.on ? fv('bonus.amount', '상여금(원)', { type: 'number' }) : ''}${fc('extra.on', '기타급여(제수당) 있음')}
     ${f.extra?.on ? `<div class="ct-wide"><label class="lbl">제수당 이름:금액</label><input class="fld" data-extra="1" value="${esc(E.extraText ?? extra)}" placeholder="예: 식대:200000, 교통비:100000"></div>` : ''}
     ${fs('payday.cycle', '임금지급 주기', { month: '매월', week: '매주', day: '매일' })}${fv('payday.day', '지급일')}${fs('pay_method', '지급방법', { '': '고르세요', direct: '근로자에게 직접지급', account: '근로자 명의 예금통장에 입금' })}</div></fieldset>
   <fieldset class="ct-fs"><legend>8. 사회보험</legend><div class="ct-days">${fc('insurance.emp', '고용보험')}${fc('insurance.ind', '산재보험')}${fc('insurance.pension', '국민연금')}${fc('insurance.health', '건강보험')}</div></fieldset>
   <div class="ct-g">${fv('written', '작성일', { type: 'date' })}</div>
   <div class="small muted">7·9·10·11 항목은 고용노동부 표준근로계약서 문구가 그대로 들어갑니다.</div>`;
}

function freeForm() {
  return `${party('employer', '회사', ['name', 'ceo', 'phone', 'addr'])}${party('party', '프리랜서', ['name', 'phone', 'addr'])}
   <fieldset class="ct-fs"><legend>업무·기간·장소</legend><div class="ct-g">${fa('scope', '업무 범위(과업 내용)')}${fv('period.start', '계약 시작일', { type: 'date' })}${fv('period.end', '계약 종료일', { type: 'date' })}
    ${fs('place.mode', '수행 방식', { '': '고르세요', 상주: '상주', 비상주: '비상주', 원격: '원격', 기타: '기타' })}${fv('place.where', '수행 장소')}</div>
    <div class="small muted">회사 밖(비상주·원격) 근무는 계정이 있으면 my AI 외근 기록, 외부 인력이면 관리자가 [외근 기록]으로 남깁니다.</div></fieldset>
   <fieldset class="ct-fs"><legend>보수·지급</legend><div class="ct-g">${fs('pay.basis', '보수 기준', { '': '고르세요', ...FB })}${fv('pay.amount', '금액(원)', { type: 'number' })}
    ${fv('terms.when', '지급 시기', { ph: '예: 매월 말일 / 검수 후 14일 이내' })}${fv('terms.method', '지급 방법', { ph: '예: 계좌 이체' })}${fc('terms.after_check', '검수 뒤 지급')}</div></fieldset>
   <fieldset class="ct-fs"><legend>결과물·원천징수·특약</legend><div class="ct-g">${fa('deliver.items', '결과물(산출물)', 2)}${fv('deliver.how', '제출 방법')}
    ${fc('withhold.target', '사업소득 원천징수 대상(3.3% 표시용 메모, 세액 계산 안 함)')}${fv('withhold.memo', '원천징수 메모')}${fa('special', '기타 특약', 2)}</div></fieldset>
   <fieldset class="ct-fs"><legend>계약 조항</legend>${fa('clauses', '조항 문구(일반 참고 문구가 미리 채워져 있습니다. 회사 사정에 맞게 고치세요)', 10)}
    <div class="small muted">일반 참고 문구이며 법률 자문이 아닙니다. 계약 전에 검토하세요.</div></fieldset>
   <div class="ct-g">${fv('written', '작성일', { type: 'date' })}</div>`;
}

function xwHtml() {
  if (!E.external || E.status === '작성 중') return '';
  const x = E.xw ||= { day: '', t_in: '09:00', t_out: '18:00', brk: 60, place: '', memo: '' };
  const rows = (E.ext_rows || []).map(w => `<tr><td class="nw">${w.day}</td><td class="nw">${w.t_in}~${w.t_out}</td><td>${w.brk}분</td><td>${PV.HM(w.net)}</td><td>${esc(w.place)}</td><td>${esc(w.memo)}</td>
    <td><button class="btn tiny btn-d" data-act="ct-xw-del" data-id="${w.id}">삭제</button></td></tr>`).join('');
  return `<fieldset class="ct-fs"><legend>외근 기록(외부 인력)</legend><div class="small muted mb">계정이 없는 프리랜서의 회사 밖 근무를 외근으로 남깁니다. 급여 계산의 근태로 씁니다.</div>
    <div class="ct-g">${['day:날짜:date', 't_in:시작:time', 't_out:끝:time', 'brk:휴게(분):number', 'place:장소:text', 'memo:메모:text'].map(s => { const [k, n, t] = s.split(':'); return `<div><label class="lbl">${n}</label><input class="fld" type="${t}" data-xw="${k}" value="${esc(x[k])}"></div>`; }).join('')}
     <div><button class="btn" data-act="ct-xw-add">외근 기록 남기기</button></div></div>
    <div class="tscroll mt"><table class="dtbl cardy"><thead><tr><th>날짜</th><th>시간</th><th>휴게</th><th>근무</th><th>장소</th><th>메모</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="muted">기록이 없습니다.</td></tr>'}</tbody></table></div></fieldset>`;
}

function sheet() {
  if (!E) return '';
  const draft = !E.id || E.status === '작성 중';
  const who = E.kind === 'labor' || E.uid
    ? `<div><label class="lbl">대상 직원</label><select class="sel fld" data-who="uid" ${E.id ? 'disabled' : ''}><option value="">${E.kind === 'free' ? '외부 인력(계정 없음)' : '고르세요'}</option>${L.users.map(u => `<option value="${u.id}" ${E.uid === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>`
    : `<div><label class="lbl">대상 직원</label><select class="sel fld" data-who="uid" ${E.id ? 'disabled' : ''}><option value="">외부 인력(계정 없음)</option>${L.users.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></div>
       <div><label class="lbl">외부 인력 이름</label><input class="fld" data-who="ext.name" value="${esc(E.ext?.name || '')}" ${E.id ? 'disabled' : ''}></div><div><label class="lbl">연락처</label><input class="fld" data-who="ext.phone" value="${esc(E.ext?.phone || '')}" ${E.id ? 'disabled' : ''}></div>`;
  const title = `${E.kind === 'labor' ? '표준 근로계약서' : '프리랜서 계약서'} ${E.id ? (draft ? '고치기' : '· 외근 기록') : '작성'}`;
  return `<div class="sheet-back" aria-hidden="true"></div><aside class="sheet ct-sheet" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="sheet-head"><b class="grow">${title}</b><button class="btn" data-act="ct-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="sheet-body">${draft ? `<div class="ct-g">${who}</div>${E.kind === 'labor' ? laborForm() : freeForm()}` : ''}${xwHtml()}
     ${E.missing?.length ? `<div class="small bad-t mt">교부하려면 채울 칸: ${E.missing.map(esc).join(', ')}</div>` : ''}${C ? cardHtml() : ''}</div>
    <div class="sheet-foot">${draft ? `<button class="btn btn-p" data-act="ct-save">${E.id ? '저장' : '작성 중으로 저장'}</button>${E.id ? '<button class="btn" data-act="ct-issue">교부</button><span class="grow"></span><button class="btn btn-d" data-act="ct-del">작성 중 삭제</button>' : ''}` : ''}
     <button class="btn" data-act="ct-close">닫기</button></div></aside>`;
}

function cardHtml() {
  return `<div class="st-confirm" role="group" aria-label="확인 카드"><b>확인 카드 · ${esc(C.title)} · 아직 저장되지 않았습니다</b>${C.lines.filter(Boolean).map(l => `<div class="small">${esc(l)}</div>`).join('')}
    ${C.end ? `<div class="ct-g"><div><label class="lbl">종료일</label><input class="fld" type="date" data-end="date" value="${esc(C.end.date)}"></div><div class="ct-wide"><label class="lbl">사유</label><input class="fld" data-end="reason" value="${esc(C.end.reason)}"></div></div>` : ''}
    <div class="row mt"><button class="btn btn-p" data-act="ct-card-ok">${esc(C.ok)}</button><button class="btn" data-act="ct-card-no">취소</button></div></div>`;
}

export function html() {
  return `<div class="ct-wrap">${listHtml()}</div>${!E && C ? `<div class="mt">${cardHtml()}</div>` : ''}${sheet()}${PV.modalHtml()}`;
}

// ---------- 동작 ----------
function body() {
  const f = structuredClone(E.form);
  if (E.planText != null && f.pay) f.pay.plan = E.planText.split(/[,\s]+/).filter(Boolean).map(s => s.split(':').map(Number)).filter(([m, n]) => m && n).map(([month, parts]) => ({ month, parts }));
  if (E.extraText != null && f.extra) f.extra.items = E.extraText.split(',').map(s => s.trim()).filter(Boolean).map(s => { const [name, a] = s.split(':'); return { name: name.trim(), amount: +String(a || '').replace(/\D/g, '') || 0 }; });
  delete f.regime; delete f.regime_daily_min; delete f.daily_min;
  return f;
}
const previewLines = v => [v.doc?.title, `${v.who || ''} · ${v.start || '?'}부터${v.open_end ? '(정함 없음)' : v.end ? ' ' + v.end + '까지' : ''} · ${v.basis_name || '기준 없음'} ${v.form?.pay?.amount != null ? PV.W(v.form.pay.amount) : ''}`,
  v.missing?.length ? `교부 전에 채울 칸: ${v.missing.join(', ')}` : ''];

async function openEdit(id, xw) {
  const v = await get('/contracts/' + id);
  E = { id, kind: v.kind, uid: v.uid, ext: v.ext, form: v.form, status: v.status, missing: v.missing, external: v.external };
  if (xw || (v.external && v.status !== '작성 중')) E.ext_rows = (await get(`/contracts/${id}/ext-work`)).rows;
}

async function runCard() {
  const c = C;
  C = null;
  try {
    await c.run();
    toast(c.done);
    await load();
    if (c.after) await c.after();
  } catch (e) { if (e.status === 401) throw e; toast(e.message || '처리하지 못했습니다.'); C = c; }
}

export async function act(a, el) {
  const pv = await PV.act(a, el, load);
  if (pv !== undefined) return pv;
  if (a === 'ct-new') {
    const kind = el.dataset.kind;
    E = { id: null, kind, uid: '', ext: { name: '', phone: '' }, form: (await get(`/contracts/prefill?kind=${kind}`).catch(() => ({ form: {} }))).form, status: '작성 중' };
    C = null; return false;
  }
  if (a === 'ct-edit') { await openEdit(el.dataset.id, el.dataset.xw === '1'); C = null; return false; }
  if (a === 'ct-close') { E = null; C = null; return false; }
  if (a === 'ct-card-no') { C = null; return false; }
  if (a === 'ct-card-ok' && C) { await runCard(); return false; }
  if (a === 'ct-save') {
    const f = body();
    const req = E.id ? () => put(`/contracts/${E.id}`, { form: f, confirm: false }) : () => post('/contracts', { kind: E.kind, uid: E.uid || null, ext: E.uid ? null : E.ext, form: f, confirm: false });
    const r = await req().catch(e => { toast(e.message); return null; });
    if (!r) return false;
    const id = E.id;
    C = { title: id ? '계약서 수정(작성 중)' : '계약서 작성(작성 중)', lines: [...previewLines(r.preview), '작성 중인 계약서는 본인에게 보이지 않습니다.'], ok: '저장', done: '저장했습니다(작성 중).',
      run: async () => { const s = id ? await put(`/contracts/${id}`, { form: f, confirm: true }) : await post('/contracts', { kind: E.kind, uid: E.uid || null, ext: E.uid ? null : E.ext, form: f, confirm: true }); await openEdit(s.contract.id); } };
    return false;
  }
  if (a === 'ct-issue') {
    const id = E.id;
    const r = await post(`/contracts/${id}/issue`, { confirm: false }).catch(e => { toast(e.message); return null; });
    if (!r) return false;
    C = { title: '계약서 교부', lines: [...previewLines(r.preview), '교부하면 본인이 보고, 내용은 덮어쓰지 않습니다(바꾸려면 변경 계약).'], ok: '교부', done: '교부했습니다.',
      run: () => post(`/contracts/${id}/issue`, { confirm: true }), after: async () => { E = null; } };
    return false;
  }
  if (a === 'ct-del') {
    const id = E.id;
    C = { title: '작성 중 계약서 삭제', lines: ['작성 중인 계약서를 지웁니다. 교부한 계약서는 지울 수 없습니다.'], ok: '삭제', done: '지웠습니다.',
      run: () => post(`/contracts/${id}/delete`, { confirm: true }), after: async () => { E = null; } };
    return false;
  }
  if (a === 'ct-end') {
    const id = el.dataset.id, r = L.rows.find(x => x.id === id);
    const st = { date: '', reason: '' };
    C = { title: '계약 종료', lines: [`${r.who} · ${r.kind_name} · ${per(r)}`, '종료일을 비우면 오늘입니다. 종료일 뒤로는 이 계약으로 급여를 계산하지 않습니다.'], ok: '종료', done: '종료했습니다.', end: st,
      run: () => post(`/contracts/${id}/end`, { date: st.date || null, reason: st.reason, confirm: true }) };
    return false;
  }
  if (a === 'ct-amend') {
    const id = el.dataset.id, r = L.rows.find(x => x.id === id);
    C = { title: '변경 계약 만들기', lines: [`${r.who} · ${r.kind_name}`, '지금 계약 내용을 복사한 새 계약(작성 중)을 만듭니다. 이전 계약은 이력으로 남고, 교부하면 새 시작일부터 새 조건을 씁니다.'], ok: '변경 계약 만들기', done: '변경 계약을 만들었습니다(작성 중).',
      run: async () => { const s = await post(`/contracts/${id}/amend`, { confirm: true }); await openEdit(s.contract.id); } };
    return false;
  }
  if (a === 'ct-xw-add') {
    const id = E.id, x = { ...E.xw, brk: +E.xw.brk || 0 };
    const r = await post(`/contracts/${id}/ext-work`, { ...x, confirm: false }).catch(e => { toast(e.message); return null; });
    if (!r) return false;
    C = { title: '외근 기록', lines: [`${r.preview.who} · ${x.day} ${x.t_in}~${x.t_out} · 휴게 ${x.brk}분 · 근무 ${PV.HM(r.preview.net)}${x.place ? ' · ' + x.place : ''}`], ok: '기록', done: '외근 기록을 남겼습니다.',
      run: () => post(`/contracts/${id}/ext-work`, { ...x, confirm: true }), after: async () => { E.xw = null; E.ext_rows = (await get(`/contracts/${id}/ext-work`)).rows; } };
    return false;
  }
  if (a === 'ct-xw-del') {
    const id = E.id, wid = el.dataset.id, w = E.ext_rows.find(x => x.id === wid);
    C = { title: '외근 기록 삭제', lines: [`${w.day} ${w.t_in}~${w.t_out}`], ok: '삭제', done: '지웠습니다.',
      run: () => post(`/ext-work/${wid}/delete`, { confirm: true }), after: async () => { E.ext_rows = (await get(`/contracts/${id}/ext-work`)).rows; } };
    return false;
  }
  return 'keep';
}

export function input(el) {
  if (el.dataset.ctq) { L.q = el.value; return 'rerender'; }
  if (el.dataset.end && C?.end) { C.end[el.dataset.end] = el.value; return; }
  if (!E) return;
  if (el.dataset.plan) { E.planText = el.value; return; }
  if (el.dataset.extra) { E.extraText = el.value; return; }
  if (el.dataset.xw) { E.xw[el.dataset.xw] = el.value; return; }
  if (el.dataset.who) { set_(E, el.dataset.who, el.value); return; }
  if (el.dataset.f && el.type !== 'checkbox' && el.tagName !== 'SELECT') {
    const v = el.dataset.t === 'num' ? (el.value === '' ? null : +el.value) : el.value;
    set_(E.form, el.dataset.f, v);
  }
}

export async function change(el) {
  if (!E) return;
  if (el.dataset.wd != null) {
    const d = +el.dataset.wd, s = new Set(E.form.work_days || []);
    el.checked ? s.add(d) : s.delete(d);
    E.form.work_days = [...s].sort();
    return;
  }
  if (el.dataset.who === 'uid') {
    E.uid = el.value;
    if (!E.id && E.uid) {
      const f = (await get(`/contracts/prefill?kind=${E.kind}&uid=${E.uid}`)).form;
      E.form = E.kind === 'labor' ? f : { ...E.form, party: { ...E.form.party, name: f.party.name } };
    }
    return 'rerender';
  }
  if (el.dataset.f && (el.type === 'checkbox' || el.tagName === 'SELECT')) {
    const v = el.type === 'checkbox' ? el.checked : el.dataset.f === 'weekly_off' ? +el.value : el.value;
    set_(E.form, el.dataset.f, v);
    return 'rerender';
  }
  if (el.dataset.f === 'pay.divisor') return 'rerender';
}
export const crumb = () => [];
