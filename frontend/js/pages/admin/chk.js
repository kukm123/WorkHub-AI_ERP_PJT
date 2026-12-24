/**
 * 근태 확인(관리자·조직 관리자)
 *  [근태 기록] 이번 주 / 이번 달 단위로 모든 기록을 최신순으로 보고(기간 이동 ‹ ›, 20건씩 페이지),
 *             구분(출근·퇴근·외근)·확인 대기·GPS 의심으로 걸러 본다. 직출·직퇴는 확정/반려, 의심 태그는 이상 없음/반려.
 *  [초과근무 신청] 따로 분리: 월 단위, 대기·승인·반려 상태별 목록과 승인/반려.
 * 의심 태그는 관리자에게만 보이며 확정 판단이 아닌 확인용이다.
 * 구현 시점: Phase 2
 */
import { get, post } from '../../core/api.js';
import { addDays, hm, md, mondayOf } from '../../core/dates.js';
import { toast } from '../../core/toast.js';
import { chip, esc, leaveName, meters, skel } from '../../core/util.js';

const PAGE = 20;
const st = { sub: 'rec', unit: 'week', anchor: null, filter: 'all', page: 1, otStatus: 'all', otMonth: null, lvStatus: 'all', lvMonth: null };
let R = null, O = null, L = null, today = null;
export const pendingCount = () => (R ? R.counts.wait : 0) + (O ? O.pending_total : 0) + (L ? L.pending_total : 0);
export const crumb = () => [st.sub === 'rec' ? '근태 기록' : st.sub === 'lv' ? '휴가 신청' : '초과근무 신청'];
export function reset() { today = null; Object.assign(st, { sub: 'rec', unit: 'week', anchor: null, filter: 'all', page: 1, otStatus: 'all', otMonth: null, lvStatus: 'all', lvMonth: null }); }

const monthStart = d => d.slice(0, 7) + '-01';
const monthEnd = d => { const [y, m] = d.slice(0, 7).split('-').map(Number); return addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1); };
const addMonths = (d, n) => { const [y, m] = d.slice(0, 7).split('-').map(Number), t = y * 12 + m - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}-01`; };
const range = () => (st.unit === 'week' ? [mondayOf(st.anchor), addDays(mondayOf(st.anchor), 6)] : [monthStart(st.anchor), monthEnd(st.anchor)]);

export async function load() {
  if (!today) today = (await get('/dev/clock')).now.slice(0, 10);
  st.anchor ||= today; st.otMonth ||= monthStart(today); st.lvMonth ||= monthStart(today);
  if (st.sub === 'rec') { const [s, e] = range(); R = await get(`/admin/attendance/records?start=${s}&end=${e}`); }
  O = await get(`/admin/ot-requests?start=${st.otMonth}&end=${monthEnd(st.otMonth)}`);
  L = await get(`/admin/leave-requests?start=${st.lvMonth}&end=${monthEnd(st.lvMonth)}`);
}

const FILTERS = [['all', '전체'], ['in', '출근'], ['out', '퇴근'], ['field', '외근'], ['wait', '확인 대기'], ['flag', 'GPS 의심(미검토)']];
const pass = (r, f) => f === 'all' || (f === 'in' && (r.kind === 'in' || r.kind === 'dirIn')) || (f === 'out' && (r.kind === 'out' || r.kind === 'dirOut'))
  || (f === 'field' && r.kind === 'field') || (f === 'wait' && r.status === '확인대기') || (f === 'flag' && r.flags.length && !r.reviewed && r.status !== '반려');
const stCls = s => (s === '확인대기' ? 'warn' : s === '반려' ? 'bad' : 'ok');
const pager = (page, pages, act) => (pages > 1 ? `<div class="row mt" style="justify-content:center"><button class="btn" data-act="${act}" data-p="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="이전 페이지">‹ 이전</button><span class="small tabular">${page} / ${pages}</span><button class="btn" data-act="${act}" data-p="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="다음 페이지">다음 ›</button></div>` : '');

function recHtml() {
  const [s, e] = range(), c = R.counts, list = R.rows.filter(r => pass(r, st.filter));
  const pages = Math.max(1, Math.ceil(list.length / PAGE)); st.page = Math.min(st.page, pages);
  const shown = list.slice((st.page - 1) * PAGE, st.page * PAGE);
  const label = st.unit === 'week' ? `${md(s)} ~ ${md(e)}` : `${s.slice(0, 4)}년 ${+s.slice(5, 7)}월`;
  const act = r => {
    if (r.status === '확인대기' && r.fix) return `<button class="btn btn-p" data-act="pun-ok" data-id="${r.id}" data-confirm="${esc(r.name)}님의 퇴근을 ${md(r.t.slice(0, 10))} ${hm(r.t)} 로 인정할까요? 확정하면 그 출근~이 시각이 근무시간으로 계산됩니다.">확정</button> <button class="btn btn-d" data-act="pun-no" data-id="${r.id}" data-confirm="퇴근 정정을 반려할까요? 반려하면 이 출근은 다시 퇴근 없음 상태가 됩니다.">반려</button>`;
    if (r.status === '확인대기') return `<button class="btn btn-p" data-act="pun-ok" data-id="${r.id}">확정</button> <button class="btn btn-d" data-act="pun-no" data-id="${r.id}" data-confirm="반려하면 이 기록은 근무시간 산정에서 제외됩니다. 반려할까요?">반려</button>`;
    if (r.flags.length && !r.reviewed && r.status !== '반려') return `<button class="btn btn-p" data-act="pun-ok" data-id="${r.id}">이상 없음</button> <button class="btn btn-d" data-act="pun-no" data-id="${r.id}" data-confirm="반려하면 이 기록은 근무시간 산정에서 제외됩니다. 반려할까요?">반려</button>`;
    return r.reviewed && r.by ? `<span class="small muted">확인 ${esc(r.by)}</span>` : '<span class="small muted">-</span>';
  };
  const rows = shown.map(r => `<tr class="${r.flags.length && !r.reviewed && r.status !== '반려' ? 'flagrow' : ''}"><td class="nw tabular">${md(r.t.slice(0, 10))} ${hm(r.t)}</td><td><b>${esc(r.name)}</b></td>
    <td class="nw">${esc(r.kind_name)}${r.fix ? ' ' + chip('퇴근 정정', 'warn') : ''}</td><td class="small">${r.fix ? `본인 입력(퇴근 누락) · 요청 ${r.req_at ? md(r.req_at.slice(0, 10)) + ' ' + hm(r.req_at) : ''}` : r.time_only || r.dist == null ? '시간만 기록' : r.client ? '외근지 · ' + esc(r.client) : '사업장과 ' + meters(r.dist)}</td>
    <td>${chip(r.status, stCls(r.status))}</td><td>${r.flags.map(x => chip(x, r.reviewed ? '' : 'bad')).join(' ') || '<span class="muted small">-</span>'}</td><td class="nw">${act(r)}</td></tr>`).join('')
    || '<tr><td colspan="7" class="muted">이 기간에 해당하는 기록이 없습니다.</td></tr>';
  return `<div class="row mb"><div class="seg" role="group" aria-label="기간 단위"><button class="btn ${st.unit === 'week' ? 'btn-p' : ''}" data-act="chk-unit" data-v="week" aria-pressed="${st.unit === 'week'}">이번 주</button><button class="btn ${st.unit === 'month' ? 'btn-p' : ''}" data-act="chk-unit" data-v="month" aria-pressed="${st.unit === 'month'}">이번 달</button></div>
      <button class="btn" data-act="chk-move" data-d="-1" aria-label="이전 기간">‹</button><b id="chk-range">${label}</b><button class="btn" data-act="chk-move" data-d="1" aria-label="다음 기간">›</button><button class="btn" data-act="chk-move" data-d="0">오늘</button></div>
    <div class="chips mb" role="group" aria-label="구분">${FILTERS.map(([k, n]) => `<button class="chipbtn ${st.filter === k ? 'on' : ''} ${k === 'flag' && c.flag ? 'alert' : ''}" data-act="chk-filter" data-v="${k}" aria-pressed="${st.filter === k}">${n} <span class="chk-n">${c[k] ?? 0}</span></button>`).join('')}</div>
    <section class="pane scroll"><table class="dtbl"><thead><tr><th>시각</th><th>직원</th><th>구분</th><th>위치</th><th>상태</th><th>GPS 의심 태그</th><th>처리</th></tr></thead><tbody>${rows}</tbody></table>
     <div class="small muted mt">${list.length}건 중 ${shown.length ? (st.page - 1) * PAGE + 1 : 0}~${(st.page - 1) * PAGE + shown.length} · 최신순 · GPS 의심은 관리자만 보이며 확정 판단이 아닌 확인용입니다(빨간 줄: 미검토).</div>
     ${pager(st.page, pages, 'chk-page')}</section>`;
}

function otHtml() {
  const m = st.otMonth, all = O.rows, cnt = s => all.filter(r => r.status === s).length;
  const list = all.filter(r => st.otStatus === 'all' || r.status === st.otStatus);
  const pages = Math.max(1, Math.ceil(list.length / PAGE)); st.page = Math.min(st.page, pages);
  const rows = list.slice((st.page - 1) * PAGE, st.page * PAGE).map(r => `<tr><td class="nw tabular">${md(r.date)}</td><td><b>${esc(r.name)}</b></td><td class="tabular nw">${esc(r.from)}~${esc(r.to)}</td><td>${esc(r.reason)}${r.warn ? `<div class="small bad-t">⚠ ${esc(r.warn)}</div>` : ''}</td>
    <td>${chip(r.status, r.status === '승인' ? 'ok' : r.status === '반려' ? 'bad' : r.status === '취소' ? '' : 'warn')}${r.decided_by ? `<div class="small muted">${esc(r.decided_by)}</div>` : ''}</td>
    <td class="nw">${r.status === '대기' ? `<button class="btn btn-p" data-act="ot-ok" data-id="${r.id}">승인</button> <button class="btn btn-d" data-act="ot-no" data-id="${r.id}">반려</button>` : '<span class="small muted">-</span>'}</td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">이 달 신청이 없습니다.</td></tr>';
  const f = (k, n, v) => `<button class="chipbtn ${st.otStatus === k ? 'on' : ''}" data-act="ot-filter" data-v="${k}" aria-pressed="${st.otStatus === k}">${n} <span class="chk-n">${v}</span></button>`;
  return `<div class="row mb"><button class="btn" data-act="ot-month" data-d="-1" aria-label="이전 달">‹</button><b id="ot-range">${m.slice(0, 4)}년 ${+m.slice(5, 7)}월</b><button class="btn" data-act="ot-month" data-d="1" aria-label="다음 달">›</button><button class="btn" data-act="ot-month" data-d="0">이번 달</button>
      <span class="small muted">전체 대기 ${O.pending_total}건(기간 무관)</span></div>
    <div class="chips mb" role="group" aria-label="상태">${f('all', '전체', all.length)}${f('대기', '대기', cnt('대기'))}${f('승인', '승인', cnt('승인'))}${f('반려', '반려', cnt('반려'))}${f('취소', '취소', cnt('취소'))}</div>
    <section class="pane scroll"><table class="dtbl"><thead><tr><th>근무일</th><th>직원</th><th>시간</th><th>사유</th><th>상태</th><th>처리</th></tr></thead><tbody>${rows}</tbody></table>
     <div class="small muted mt">외근일은 승인된 시간만 초과로 인정됩니다. 대기 건이 먼저, 그다음 날짜순입니다.</div>${pager(st.page, pages, 'chk-page')}</section>`;
}

function lvHtml() {
  const m = st.lvMonth, all = L.rows, cnt = s => all.filter(r => r.status === s).length;
  const list = all.filter(r => st.lvStatus === 'all' || r.status === st.lvStatus);
  const pages = Math.max(1, Math.ceil(list.length / PAGE)); st.page = Math.min(st.page, pages);
  // v4.98 여러 날 신청은 한 줄(묶음 전체 승인·반려), 승인 건은 [취소](마감 전, 잔여 복원)
  const what = r => (r.days > 1 ? `${esc(r.summary)}` : `${esc(leaveName(r))}${r.unit === 'hours' ? '' : ` <span class="small muted">${r.hours}h</span>`}`);
  const rows = list.slice((st.page - 1) * PAGE, st.page * PAGE).map(r => `<tr><td class="nw tabular">${md(r.date)}${r.days > 1 ? `~${md(r.end)}` : ''}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.type)}</td><td>${what(r)}${r.past ? '<div class="small bad-t">⚠ 지난 날짜로 신청</div>' : ''}</td>
    <td>${chip(r.status, r.status === '승인' ? 'ok' : r.status === '반려' ? 'bad' : r.status === '취소' ? '' : 'warn')}${r.decided_by || r.cancelled_by ? `<div class="small muted">${esc(r.cancelled_by || r.decided_by)}</div>` : ''}</td>
    <td class="nw">${r.status === '대기' ? `<button class="btn btn-p" data-act="lv-ok" data-id="${r.id}"${r.days > 1 ? ` data-confirm="${esc(r.name)} · ${esc(r.summary)} 전체를 승인할까요?"` : ''}>승인</button> <button class="btn btn-d" data-act="lv-no" data-id="${r.id}">반려</button>`
      : r.status === '승인' ? `<button class="btn" data-act="lv-cancel" data-id="${r.id}" data-confirm="${esc(r.name)} · ${esc(r.summary)} 휴가를 취소할까요? 잔여가 돌아오고 본인에게 알립니다(마감된 주는 제외).">취소</button>` : '<span class="small muted">-</span>'}</td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">이 달 신청이 없습니다.</td></tr>';
  const f = (k, n, v) => `<button class="chipbtn ${st.lvStatus === k ? 'on' : ''}" data-act="lv-filter" data-v="${k}" aria-pressed="${st.lvStatus === k}">${n} <span class="chk-n">${v}</span></button>`;
  return `<div class="row mb"><button class="btn" data-act="lv-month" data-d="-1" aria-label="이전 달">‹</button><b id="lv-range">${m.slice(0, 4)}년 ${+m.slice(5, 7)}월</b><button class="btn" data-act="lv-month" data-d="1" aria-label="다음 달">›</button><button class="btn" data-act="lv-month" data-d="0">이번 달</button>
      <span class="small muted">전체 대기 ${L.pending_total}건(기간 무관)</span></div>
    <div class="chips mb" role="group" aria-label="상태">${f('all', '전체', all.length)}${f('대기', '대기', cnt('대기'))}${f('승인', '승인', cnt('승인'))}${f('반려', '반려', cnt('반려'))}${f('취소', '취소', cnt('취소'))}</div>
    <section class="pane scroll"><table class="dtbl"><thead><tr><th>휴가일</th><th>직원</th><th>구분</th><th>내용</th><th>상태</th><th>처리</th></tr></thead><tbody>${rows}</tbody></table>
     <div class="small muted mt">승인하면 연차·보상휴가 잔여에서 차감됩니다. 대기 건이 먼저, 그다음 날짜순입니다.</div>${pager(st.page, pages, 'chk-page')}</section>`;
}

export function html() {
  if (!R && st.sub === 'rec') return skel(8, 'table');
  const tabs = `<div class="tabs-l3" role="tablist" aria-label="근태 확인 메뉴"><button class="tab ${st.sub === 'rec' ? 'on' : ''}" role="tab" aria-selected="${st.sub === 'rec'}" data-act="chk-sub" data-v="rec">근태 기록 ${R?.counts.wait ? `<span class="badge">${R.counts.wait}</span>` : ''}</button>
    <button class="tab ${st.sub === 'ot' ? 'on' : ''}" role="tab" aria-selected="${st.sub === 'ot'}" data-act="chk-sub" data-v="ot">초과근무 신청 ${O?.pending_total ? `<span class="badge">${O.pending_total}</span>` : ''}</button>
    <button class="tab ${st.sub === 'lv' ? 'on' : ''}" role="tab" aria-selected="${st.sub === 'lv'}" data-act="chk-sub" data-v="lv">휴가 신청 ${L?.pending_total ? `<span class="badge">${L.pending_total}</span>` : ''}</button></div>`;
  return tabs + (st.sub === 'rec' ? recHtml() : st.sub === 'lv' ? lvHtml() : otHtml());
}

export async function act(a, el) {
  const id = el.dataset.id, v = el.dataset.v;
  if (a === 'chk-sub') { st.sub = v; st.page = 1; return; }
  if (a === 'chk-unit') { st.unit = v; st.anchor = today; st.page = 1; return; }
  if (a === 'chk-move') { const d = +el.dataset.d; st.anchor = d === 0 ? today : st.unit === 'week' ? addDays(st.anchor, 7 * d) : addMonths(st.anchor, d); st.page = 1; return; }
  if (a === 'chk-filter') { st.filter = v; st.page = 1; return false; }
  if (a === 'ot-filter') { st.otStatus = v; st.page = 1; return false; }
  if (a === 'ot-month') { const d = +el.dataset.d; st.otMonth = d === 0 ? monthStart(today) : addMonths(st.otMonth, d); st.page = 1; return; }
  if (a === 'lv-filter') { st.lvStatus = v; st.page = 1; return false; }
  if (a === 'lv-month') { const d = +el.dataset.d; st.lvMonth = d === 0 ? monthStart(today) : addMonths(st.lvMonth, d); st.page = 1; return; }
  if (a === 'chk-page') { st.page = +el.dataset.p; return false; }
  if (a === 'pun-ok') await post(`/admin/attendance/${id}/confirm`);
  else if (a === 'pun-no') await post(`/admin/attendance/${id}/reject`);
  else if (a === 'ot-ok') await post(`/admin/ot-requests/${id}/approve`);
  else if (a === 'ot-no') await post(`/admin/ot-requests/${id}/reject`);
  else if (a === 'lv-ok') await post(`/admin/leaves/${id}/approve`);
  else if (a === 'lv-no') await post(`/admin/leaves/${id}/reject`);
  else if (a === 'lv-cancel') await post(`/admin/leaves/${id}/cancel`);
  else return false;
  toast('처리했습니다.');
}
