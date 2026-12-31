/**
 * v5.7d 상주·비상주 프로젝트 인원 모집 창(PJT수행 우측 [인원 모집 열기], 왼쪽 [모집 중인 건]).
 * - 근무 형태(상주 근무지 / 비상주 원격 가능) · 필요 인원(역할·인원·기간·투입율, 부족 인원) — 고치는 것은 PM·소유자·전사 관리자.
 * - 사내 후보: 번호 목록(이름·직급·조직·남은 투입율). 남은 투입율 숫자는 관리자만 본다. 역할·기술로 거르지 않는다.
 * - 후보를 누르면 확인 카드(넣을 값·예상 인건비)만 뜬다. [투입 확정]을 눌러야 투입 인력에 들어간다. [취소]면 넣지 않는다. 투입 확정은 PM.
 * - 모집 건: 부족 인원을 올린다(외부 게시·연락 없음). 외부 후보는 이 목록에만 있고 계정·방 초대·투입 인력·발주를 만들지 않는다.
 * - 참고 링크는 사람이 붙인 주소일 뿐, 워크허브가 열거나 가져오지 않는다.
 * 창 안의 클릭·입력은 data-st 로만 처리하고 화면 전역 처리(data-act, input/change)로 흘려보내지 않는다.
 */
import { esc } from '../core/util.js';
import { del, get, patch, post, put } from '../core/api.js';
import { toast } from '../core/toast.js';

let st = null;      // {pid, s, view, need, cands, card, rec, recManage, all, editWork, editNeeds, draft, changed, onChange, back, busy}

const pct = r => `${Math.round((+r || 0) * 100)}%`;
const md = s => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : '');
const span = (a, b) => `${a ? a.slice(0, 4) + '. ' + md(a) : '?'} ~ ${b ? b.slice(0, 4) + '. ' + md(b) : '?'}`;
const won = n => `${Math.round(+n || 0).toLocaleString('ko-KR')}원`;
const STATUS_CLS = { '모집 중': 'warn', '후보 검토': '', '마감': 'ok', '검토 전': '', '적합': 'ok', '제외': 'bad' };
const workLine = w => w.mode === '상주' ? `상주 · 근무지 ${esc(w.site || '-')}` : w.mode === '비상주' ? `비상주 · ${w.remote ? '원격 가능' : '원격 불가(방문 근무)'}` : '근무 형태 미지정';

function shell(inner) {
  const back = document.createElement('div');
  back.className = 'dlg-back fl-back st-back';
  back.innerHTML = `<div class="fl-modal card st-modal" role="dialog" aria-modal="true" aria-label="인원 모집"><div class="st-body">${inner}</div></div>`;
  document.body.appendChild(back);
  back.addEventListener('click', onClick);
  back.addEventListener('keydown', onKey);
  for (const ev of ['input', 'change']) back.addEventListener(ev, e => e.stopPropagation());   // 화면 전역 입력 처리로 보내지 않는다
  document.addEventListener('keydown', onEsc, true);
  return back;
}

export async function open(pid, { onChange } = {}) {
  close();
  const back = shell('<div class="muted small">불러오는 중…</div>');
  st = { pid, view: 'main', back, onChange, changed: false };
  try { st.s = await get(`/projects/${pid}/staffing`); } catch (e) { return fail(e); }
  paint();
  back.querySelector('[data-st="close"]')?.focus();
}

export async function openAll({ onChange } = {}) {
  close();
  const back = shell('<div class="muted small">불러오는 중…</div>');
  st = { pid: null, view: 'all', back, onChange, changed: false };
  try { st.all = await get('/recruits'); } catch (e) { return fail(e); }
  paint();
}

function fail(e) {
  st.back.querySelector('.st-body').innerHTML = `<div class="row fl-head"><b>인원 모집</b><button class="btn tiny" data-st="close">닫기</button></div><p class="muted">${esc(e.message || '불러오지 못했습니다.')}</p>`;
}

export function close() {
  if (!st?.back) { st = null; return; }
  document.removeEventListener('keydown', onEsc, true);
  st.back.remove();
  const { changed, onChange } = st;
  st = null;
  if (changed) onChange?.();
}

const onEsc = e => {
  if (e.key !== 'Escape' || !st) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (st.card) { st.card = null; paint(); } else close();
};
function onKey(e) {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-st][role="button"]')) { e.preventDefault(); onClick(e); }
}
const val = id => st.back.querySelector('#' + id)?.value ?? '';
const checked = id => !!st.back.querySelector('#' + id)?.checked;

async function onClick(e) {
  if (e.target === st?.back) return close();
  const el = e.target.closest('[data-st]');
  if (!el || el.disabled || st.busy) return;
  const a = el.dataset.st;
  if (a === 'close') return close();
  st.busy = true;
  try { await act(a, el); } catch (err) { toast(err.message || '처리하지 못했습니다.'); } finally { if (st) { st.busy = false; paint(); } }
}

async function reloadS() { if (st.pid) st.s = await get(`/projects/${st.pid}/staffing`); }

async function act(a, el) {
  const pid = st.pid;
  if (a === 'back') { st.view = st.pid ? 'main' : 'all'; st.card = null; st.rec = null; if (st.view === 'all') st.all = await get('/recruits'); return; }
  if (a === 'all') { st.all = await get('/recruits'); st.view = 'all'; return; }
  // 근무 형태
  if (a === 'work-edit') { st.editWork = true; st.wmode = null; return; }
  if (a === 'work-cancel') { st.editWork = false; st.wmode = null; return; }
  if (a === 'work-mode') { st.wmode = el.value; return; }
  if (a === 'work-save') {
    const mode = st.back.querySelector('input[name="st-mode"]:checked')?.value || '미지정';
    await put(`/projects/${pid}/work`, { mode, site: val('st-site').trim(), remote: mode === '비상주' ? checked('st-remote') : null });
    st.editWork = false; st.wmode = null; st.changed = true; toast('근무 형태를 저장했습니다.');
    return reloadS();
  }
  // 필요 인원
  if (a === 'needs-edit') { st.editNeeds = true; st.draft = st.s.needs.map(n => ({ id: n.id, role: n.role, count: n.count, start: n.from, end: n.to, rate: Math.round(n.rate * 100) })); return; }
  if (a === 'needs-cancel') { st.editNeeds = false; return; }
  if (a === 'needs-add') { readNeeds(); st.draft.push({ role: '', count: 1, start: '', end: '', rate: 100 }); return; }
  if (a === 'needs-del') { readNeeds(); st.draft.splice(+el.dataset.i, 1); return; }
  if (a === 'needs-save') {
    readNeeds();
    await put(`/projects/${pid}/needs`, { rows: st.draft.map(x => ({ id: x.id || null, role: x.role.trim(), count: Math.trunc(+x.count), rate: (+x.rate) / 100, start: x.start || null, end: x.end || null })) });
    st.editNeeds = false; st.changed = true; toast('필요 인원을 저장했습니다. 사람은 자동으로 넣지 않습니다.');
    return reloadS();
  }
  // 사내 후보 → 확인 카드 → 투입
  if (a === 'cands') { st.need = el.dataset.id; st.cands = await get(`/projects/${pid}/needs/${st.need}/candidates`); st.card = null; st.view = 'cand'; return; }
  if (a === 'pick') {
    if (!st.cands.can_assign) return;
    const r = await post(`/projects/${pid}/needs/${st.need}/assign`, { uid: el.dataset.uid, confirm: false });   // 미리보기만(저장 안 함)
    st.card = { uid: el.dataset.uid, ...r.card };
    return;
  }
  if (a === 'pick-cancel') { st.card = null; toast('투입하지 않았습니다.'); return; }
  if (a === 'pick-ok') {
    const r = await post(`/projects/${pid}/needs/${st.need}/assign`, { uid: st.card.uid, confirm: true });
    if (r.saved) { toast(`${r.card.name}님을 투입 인력에 넣었습니다.`); st.changed = true; }
    st.card = null;
    await reloadS();
    st.cands = await get(`/projects/${pid}/needs/${st.need}/candidates`);
    return;
  }
  // 모집 건
  if (a === 'rec-new') {
    const n = st.s.needs.find(x => x.id === el.dataset.id);
    const cnt = Math.trunc(+val('st-rc-' + n.id)) || n.short;
    const r = await post(`/projects/${pid}/recruits`, { need_id: n.id, count: cnt });
    toast('모집 건을 올렸습니다. 외부 게시·연락은 하지 않습니다.');
    st.changed = true; await reloadS();
    st.rec = r; st.recManage = true; st.view = 'rec';
    return;
  }
  if (a === 'rec-open') {
    const list = st.view === 'all' ? st.all : st.s.recruits;
    st.rec = list.find(r => r.id === el.dataset.id);
    st.recManage = st.view === 'all' ? true : !!st.s.manage;
    st.view = 'rec';
    return;
  }
  if (a === 'rec-status') { st.rec = await patch(`/recruits/${st.rec.id}`, { status: val('st-rstatus') }); toast('모집 상태를 바꿨습니다.'); st.changed = true; return reloadS(); }
  if (a === 'cand-add') {
    const on = st.back.querySelector('input[name="st-on"]:checked')?.value;
    st.rec = await post(`/recruits/${st.rec.id}/cands`, { name: val('st-cn').trim(), role: val('st-cr').trim(), avail_from: val('st-cf') || null, avail_to: val('st-ct') || null,
      onsite_ok: on === 'y' ? true : on === 'n' ? false : null, memo: val('st-cm').trim() });
    toast('외부 후보를 모집 건에 넣었습니다(계정·방 초대 없음).');
    return reloadS();
  }
  if (a === 'cand-status') { st.rec = await patch(`/recruits/${st.rec.id}/cands/${el.dataset.id}`, { status: el.dataset.to }); return; }
  if (a === 'link-add') {
    st.rec = await post(`/recruits/${st.rec.id}/links`, { url: val('st-lu').trim(), src: val('st-ls').trim(), checked: val('st-ld') || null });
    toast('참고 링크를 붙였습니다.');
    return;
  }
  if (a === 'link-del') { st.rec = await del(`/recruits/${st.rec.id}/links/${el.dataset.id}`); return; }
}

function readNeeds() {
  st.draft = st.draft.map((x, i) => ({ ...x, role: val(`st-nr-${i}`), count: val(`st-nc-${i}`), start: val(`st-nf-${i}`), end: val(`st-nt-${i}`), rate: val(`st-np-${i}`) }));
}

// ---------- 그리기 ----------
function head(title, backBtn) {
  return `<div class="row fl-head"><div class="row" style="gap:.4rem;flex-wrap:nowrap;min-width:0">${backBtn ? '<button class="btn tiny" data-st="back" aria-label="뒤로">← 뒤로</button>' : ''}<h2 class="st-title trunc">${title}</h2></div>
    <button class="btn tiny" data-st="close">닫기</button></div>`;
}

function paint() {
  if (!st?.back) return;
  const body = st.back.querySelector('.st-body');
  body.innerHTML = st.view === 'cand' ? candView() : st.view === 'rec' ? recView() : st.view === 'all' ? allView() : mainView();
}

function workBox(s) {
  if (!st.editWork) {
    return `<div class="st-sec"><div class="row" style="justify-content:space-between"><h3>근무 형태</h3>${s.manage ? '<button class="btn tiny" data-st="work-edit">수정</button>' : ''}</div>
      <div class="small">${workLine(s.work)}</div><div class="small muted">프로젝트 구분(제안·구축 등)과는 따로 정합니다. 근무지는 고객사와 따로 적습니다.</div></div>`;
  }
  const w = s.work, mode = st.wmode || w.mode;
  const r = (v, n) => `<label class="stage-kind ${mode === v ? 'on' : ''}"><input type="radio" name="st-mode" value="${v}" data-st="work-mode" ${mode === v ? 'checked' : ''}> <b>${n}</b></label>`;
  return `<div class="st-sec"><h3>근무 형태</h3><div class="row mb" role="radiogroup" aria-label="근무 형태">${r('상주', '상주')}${r('비상주', '비상주')}${r('미지정', '미지정')}</div>
    ${mode === '상주' ? `<label class="lbl" for="st-site">근무지 <span class="muted">(필수 · 고객사와 별도)</span></label><input id="st-site" class="fld mb" maxlength="60" value="${esc(w.site || '')}" placeholder="예: 고객사 본사 3층">` : ''}
    ${mode === '비상주' ? `<label class="small"><input type="checkbox" id="st-remote" ${w.remote ? 'checked' : ''}> 원격 근무 가능</label>` : ''}
    <div class="row mt"><button class="btn btn-p" data-st="work-save">저장</button><button class="btn" data-st="work-cancel">취소</button></div></div>`;
}

function needCard(n, s) {
  const open = s.recruits.find(r => r.need_id === n.id && r.status !== '마감');
  const rec = s.manage && n.short > 0 && !open && s.work.mode !== '미지정'
    ? `<span class="row" style="gap:.3rem;flex-wrap:nowrap"><input id="st-rc-${esc(n.id)}" class="fld" type="number" min="1" max="${n.short}" value="${n.short}" style="width:4rem" aria-label="${esc(n.role)} 모집 인원"><button class="btn tiny" data-st="rec-new" data-id="${esc(n.id)}">모집 올리기</button></span>` : '';
  return `<div class="st-card"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b class="trunc">${esc(n.role)} ${n.count}명</b>
      <span class="chip ${n.short ? 'warn' : 'ok'}">${n.short ? `부족 ${n.short}명` : '충족'}</span></div>
    <div class="small muted">${span(n.from, n.to)} · 필요 투입율 ${pct(n.rate)} · 투입 ${n.filled}명</div>
    <div class="small muted">${workLine(s.work)}</div>
    <div class="row mt" style="gap:.4rem"><button class="btn tiny" data-st="cands" data-id="${esc(n.id)}">사내 후보 보기</button>${rec}${open ? `<span class="chip">${esc(open.status)}</span>` : ''}
      ${s.manage && n.short > 0 && s.work.mode === '미지정' ? '<span class="small muted">모집 건은 근무 형태를 정한 뒤 올릴 수 있습니다.</span>' : ''}</div></div>`;
}

function needsEdit() {
  const rows = st.draft.map((x, i) => `<div class="st-card st-edit">
    <div class="grid2"><div><label class="lbl" for="st-nr-${i}">역할</label><input id="st-nr-${i}" class="fld" maxlength="20" value="${esc(x.role)}" placeholder="예: 백엔드 개발"></div>
      <div><label class="lbl" for="st-nc-${i}">인원 수</label><input id="st-nc-${i}" class="fld" type="number" min="1" max="20" value="${esc(x.count)}"></div>
      <div><label class="lbl" for="st-nf-${i}">시작 <span class="muted">(비우면 착수일)</span></label><input id="st-nf-${i}" class="fld" type="date" value="${esc(x.start || '')}"></div>
      <div><label class="lbl" for="st-nt-${i}">종료 <span class="muted">(비우면 종료일)</span></label><input id="st-nt-${i}" class="fld" type="date" value="${esc(x.end || '')}"></div>
      <div><label class="lbl" for="st-np-${i}">필요 투입율 (%)</label><input id="st-np-${i}" class="fld" type="number" min="5" max="100" step="5" value="${esc(x.rate)}"></div>
      <div style="align-self:end"><button class="btn btn-d tiny" data-st="needs-del" data-i="${i}" aria-label="${i + 1}번째 줄 삭제">줄 삭제</button></div></div></div>`).join('');
  return `${rows || '<div class="small muted mb">줄이 없습니다.</div>'}<div class="row mt"><button class="btn" data-st="needs-add">+ 줄 추가</button></div>
    <div class="small muted mt">저장은 프로젝트 정보를 고치는 것입니다. 사람을 자동으로 넣지 않습니다. PM은 한 명이라 필요 인원에 넣지 않습니다.</div>
    <div class="row mt"><button class="btn btn-p" data-st="needs-save">필요 인원 저장</button><button class="btn" data-st="needs-cancel">취소</button></div>`;
}

function recCard(r) {
  return `<div class="st-card" data-rid="${esc(r.id)}"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b class="trunc">${r.code ? esc(r.code) + ' · ' : ''}${esc(r.role)} ${r.count}명</b><span class="chip ${STATUS_CLS[r.status] || ''}">${esc(r.status)}</span></div>
    ${r.title ? `<div class="small trunc">${esc(r.title)}</div>` : ''}
    <div class="small muted">${workLine(r)} · ${span(r.from, r.to)} · ${pct(r.rate)}</div>
    <div class="small muted">외부 후보 검토 전 ${r.cand_n['검토 전']} · 적합 ${r.cand_n['적합']} · 제외 ${r.cand_n['제외']} · 참고 링크 ${(r.links || []).length}</div>
    <div class="row mt"><button class="btn tiny" data-st="rec-open" data-id="${esc(r.id)}">열기</button></div></div>`;
}

function mainView() {
  const s = st.s;
  const needs = st.editNeeds ? needsEdit() : (s.needs.length ? s.needs.map(n => needCard(n, s)).join('') : '<div class="small muted">필요 인원이 없습니다.</div>');
  return `${head('인원 모집 · 근무 형태 · 필요 인원')}
    ${workBox(s)}
    <div class="st-sec"><div class="row" style="justify-content:space-between"><h3>필요 인원</h3>${s.manage && !st.editNeeds ? '<button class="btn tiny" data-st="needs-edit">필요 인원 편집</button>' : ''}</div>
      <div class="small muted mb">이미 투입된 인력을 역할별로 세어 부족 인원을 보여 줍니다.</div><div class="st-list">${needs}</div></div>
    <div class="st-sec"><div class="row" style="justify-content:space-between"><h3>모집 건 (${s.recruits.length})</h3>${s.manage ? '<button class="btn tiny" data-st="all">모집 중인 건 모두 보기</button>' : ''}</div>
      <div class="st-list">${s.recruits.length ? s.recruits.map(recCard).join('') : '<div class="small muted">올린 모집 건이 없습니다. 사내 후보로 채우지 못한 인원을 모집 건으로 올립니다.</div>'}</div>
      <div class="small muted mt">외부에 공고를 게시하거나 후보자에게 연락하지 않습니다.</div></div>`;
}

function candView() {
  const c = st.cands, n = c.need;
  const rows = c.rows.map(x => {
    const line = `<span class="mdn">${x.n}.</span><span class="grow"><b>${esc(x.name)}</b> · ${esc(x.rank || '-')} · ${esc(x.org)}${c.show_free ? ` · 남은 투입율 ${pct(x.free)}` : ''}</span>`;
    return c.can_assign ? `<div class="st-row on" role="button" tabindex="0" data-st="pick" data-uid="${esc(x.uid)}" aria-label="${x.n}번 ${esc(x.name)} 고르기">${line}<span class="small muted">고르기</span></div>`
      : `<div class="st-row">${line}</div>`;
  }).join('');
  const card = st.card ? `<div class="st-confirm" role="group" aria-label="투입 확인 카드"><b>확인 카드 · 아직 투입되지 않았습니다</b>
      <div class="small">${esc(st.card.name)}님을 <b>${esc(st.card.role)}</b>(으)로 투입합니다.</div>
      <div class="small">투입율 ${pct(st.card.rate)} · ${span(st.card.from, st.card.to)} · ${st.card.mm} M/M</div>
      <div class="small">예상 인건비 ${won(st.card.cost)} <span class="muted">(${esc(st.card.grade)} 기준 월 투입금 ${won(st.card.monthly)} × M/M, 기존 방식)</span></div>
      <div class="small muted">근무 형태 ${esc(st.card.work)}</div>
      <div class="row mt"><button class="btn btn-p" data-st="pick-ok">투입 확정</button><button class="btn" data-st="pick-cancel">취소</button></div></div>` : '';
  return `${head(`사내 후보 · ${esc(n.role)} ${n.count}명 (부족 ${n.short}명)`, true)}
    <div class="small muted mb">${span(n.from, n.to)} · 필요 투입율 ${pct(n.rate)} · ${esc(c.basis)}</div>
    ${card}
    <div class="st-cands">${rows || '<div class="small muted">그 기간에 남은 투입율이 모자라지 않는 재직자가 없습니다. 모집 건으로 올릴 수 있습니다.</div>'}</div>
    <div class="small muted mt">${c.can_assign ? '후보를 고르면 확인 카드가 뜹니다. [투입 확정]을 눌러야 투입 인력에 들어갑니다.' : '투입 확정은 이 프로젝트의 PM이 확인 카드에서 합니다.'}${c.show_free ? '' : ' 남은 투입율은 PM과 소유자·전사 관리자만 봅니다.'}</div>`;
}

function recView() {
  const r = st.rec, m = st.recManage;
  const cands = m ? (r.cands || []).map(c => `<div class="st-card"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b class="trunc">${esc(c.name)}${c.role ? ' · ' + esc(c.role) : ''}</b><span class="chip ${STATUS_CLS[c.status] || ''}">${esc(c.status)}</span></div>
      <div class="small muted">가능 ${c.avail_from || c.avail_to ? span(c.avail_from, c.avail_to) : '미정'} · 상주 ${c.onsite_ok === true ? '가능' : c.onsite_ok === false ? '불가' : '미확인'}</div>
      ${c.memo ? `<div class="small">${esc(c.memo)}</div>` : ''}
      ${r.status !== '마감' ? `<div class="row mt" style="gap:.3rem">${['검토 전', '적합', '제외'].filter(s => s !== c.status).map(s => `<button class="btn tiny" data-st="cand-status" data-id="${esc(c.id)}" data-to="${s}">${s}</button>`).join('')}</div>` : ''}</div>`).join('')
    : '';
  const addCand = m && r.status !== '마감' ? `<div class="st-card st-edit"><b class="small">외부 후보 등록</b>
      <div class="grid2"><div><label class="lbl" for="st-cn">이름 또는 표시명</label><input id="st-cn" class="fld" maxlength="30"></div><div><label class="lbl" for="st-cr">역할</label><input id="st-cr" class="fld" maxlength="20" value="${esc(r.role)}"></div>
        <div><label class="lbl" for="st-cf">가능 시작</label><input id="st-cf" class="fld" type="date"></div><div><label class="lbl" for="st-ct">가능 종료</label><input id="st-ct" class="fld" type="date"></div></div>
      <div class="row small mt" role="radiogroup" aria-label="상주 가능 여부">상주 가능 <label><input type="radio" name="st-on" value="y"> 가능</label><label><input type="radio" name="st-on" value="n"> 불가</label><label><input type="radio" name="st-on" value="" checked> 미확인</label></div>
      <label class="lbl" for="st-cm">메모</label><textarea id="st-cm" class="fld" rows="2" maxlength="300"></textarea>
      <div class="row mt"><button class="btn btn-p" data-st="cand-add">후보 추가</button></div></div>` : '';
  const links = (r.links || []).map(l => `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><a class="trunc" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(l.src || l.url)}</a>
      <span class="muted" style="flex:none">확인 ${esc(l.checked)}</span>${m ? `<button class="btn tiny btn-d" data-st="link-del" data-id="${esc(l.id)}" aria-label="${esc(l.src)} 링크 빼기">빼기</button>` : ''}</div>`).join('');
  const addLink = m ? `<div class="grid2 mt"><div><label class="lbl" for="st-lu">링크 (http·https)</label><input id="st-lu" class="fld" type="url" maxlength="500" placeholder="https://"></div>
      <div><label class="lbl" for="st-ls">출처 이름</label><input id="st-ls" class="fld" maxlength="40"></div><div><label class="lbl" for="st-ld">확인한 날짜</label><input id="st-ld" class="fld" type="date"></div>
      <div style="align-self:end"><button class="btn tiny" data-st="link-add">링크 붙이기</button></div></div>` : '';
  const status = m ? `<span class="row" style="gap:.3rem;flex-wrap:nowrap"><select id="st-rstatus" class="sel" aria-label="모집 상태">${['모집 중', '후보 검토', '마감'].map(s => `<option ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="btn tiny" data-st="rec-status">상태 저장</button></span>`
    : `<span class="chip ${STATUS_CLS[r.status] || ''}">${esc(r.status)}</span>`;
  return `${head(`모집 건 · ${esc(r.role)} ${r.count}명`, true)}
    <div class="st-sec"><div class="row" style="justify-content:space-between">${r.code ? `<b class="small">${esc(r.code)} ${esc(r.title || '')}</b>` : '<span></span>'}${status}</div>
      <div class="small">${workLine(r)} · ${span(r.from, r.to)} · 필요 투입율 ${pct(r.rate)}</div></div>
    <div class="st-sec"><h3>외부 후보</h3>
      <div class="small muted mb">외부 후보는 워크허브 계정을 만들지 않고 프로젝트 방에 초대하지 않으며 투입 인력에도 넣지 않습니다. '적합'으로 바꿔도 계약·발주가 생기지 않습니다. 비용은 외주비로 관리합니다.</div>
      ${m ? `<div class="st-list">${cands || '<div class="small muted">등록한 외부 후보가 없습니다.</div>'}</div>${addCand}`
    : `<div class="small">검토 전 ${r.cand_n['검토 전']} · 적합 ${r.cand_n['적합']} · 제외 ${r.cand_n['제외']}</div><div class="small muted">외부 후보의 이름과 메모는 PM과 소유자·전사 관리자만 봅니다.</div>`}</div>
    <div class="st-sec"><h3>참고 링크</h3><div class="small muted mb">사람이 확인한 공고·자료 주소만 붙입니다. 워크허브는 이 주소를 열거나 내용을 가져오지 않습니다.</div>
      ${links || '<div class="small muted">붙인 링크가 없습니다.</div>'}${addLink}</div>`;
}

function allView() {
  return `${head('모집 중인 건 (모집 중 · 후보 검토)', !!st.pid)}
    <div class="small muted mb">PM은 자기가 PM인 프로젝트, 소유자·전사 관리자는 모든 프로젝트의 모집 건을 봅니다.</div>
    <div class="st-list">${st.all.length ? st.all.map(recCard).join('') : '<div class="small muted">진행 중인 모집 건이 없습니다.</div>'}</div>`;
}
