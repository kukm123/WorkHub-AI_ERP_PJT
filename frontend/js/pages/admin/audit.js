/**
 * 로그·모니터링(전사 관리자·소유자)
 *  · 감사 로그: 누가 무엇을 바꿨나(시각·처리자·작업·대상·비고, 삭제 불가, 최근 100건)
 *  · 오류 코드: 사용자가 만난 API 오류(일 기준) — 코드별 집계 + 최근 기록
 *  · 접속 시간: 사용자별 하루의 최초·마지막 접속과 사용 기기
 *  · AI 토큰: 사용자별 일간 입력/출력 토큰(호출 종류별 내역)
 * 구현 시점: Phase 1(감사) · Phase 7(모니터링)
 */
import { get } from '../../core/api.js';
import { addDays, hm, md } from '../../core/dates.js';
import { chip, esc, skel } from '../../core/util.js';

const SUBS = [['audit', '감사 로그'], ['errors', '오류 코드'], ['access', '접속 시간'], ['ai', 'AI 토큰']];
let sub = 'audit', day = null, rows = [], M = null;

const CODE_NAME = {
  bad_request: '입력 형식 오류', unauthorized: '인증 필요', token_expired: '세션 만료', token_revoked: '세션 무효화(재로그인)', invalid_token: '유효하지 않은 토큰',
  forbidden: '권한 없음', not_active: '미승인 계정', out_of_scope: '담당 조직 밖', mobile_only: '모바일 전용', not_found: '대상 없음', conflict: '충돌·중복',
  rule_violation: '규칙 위반', out_of_radius: '사업장 반경 밖', in_client_site: '외근지 안', field_regime: '외근직 출퇴근 불가', already_in: '이미 출근',
  no_open_in: '출근 기록 없음', week_closed: '마감된 주', week_not_over: '주 미종료', insufficient_leave: '휴가 잔여 부족', internal_error: '서버 내부 오류',
};
const n = v => Number(v || 0).toLocaleString('ko-KR');
const KIND = { classify: '판단', system: '시스템', general: '검색', other: '기타', internal: '데이터 분석' };

export async function load() {
  if (sub === 'audit') { rows = await get('/admin/audit?limit=100'); return; }
  M = await get(`/admin/monitor/${sub}` + (day ? `?day=${day}` : ''));
  day = M.day;
}

const dayBar = () => `<div class="row mb"><button class="btn" data-act="mon-day" data-d="-1" aria-label="전날">‹</button><input type="date" class="fld" style="width:auto" id="mon-day" data-mon-day="1" value="${esc(day)}" aria-label="조회 날짜"><button class="btn" data-act="mon-day" data-d="1" aria-label="다음날">›</button><button class="btn" data-act="mon-day" data-d="0">오늘</button></div>`;

function auditHtml() {
  const body = rows.map(a => `<tr><td class="tabular nw">${md(a.t.slice(0, 10))} ${hm(a.t)}</td><td>${esc(a.by)}</td><td>${esc(a.what)}</td><td>${esc(a.target)}</td><td class="small">${esc(a.note)}</td></tr>`).join('')
    || '<tr><td colspan="5" class="muted">기록이 없습니다.</td></tr>';
  return `<div class="bold mb">감사 로그 <span class="muted small">누가 무엇을 바꿨는지(삭제 불가, 최근 100건)</span></div><table class="dtbl"><thead><tr><th>시각</th><th>처리자</th><th>작업</th><th>대상</th><th>비고</th></tr></thead><tbody>${body}</tbody></table>`;
}

function errorsHtml() {
  const codes = M.codes.map(c => `<tr><td><b>${esc(c.code)}</b><div class="small muted">${esc(CODE_NAME[c.code] || '')}</div></td><td>${chip(String(c.status), c.status >= 500 ? 'bad' : c.status === 401 || c.status === 403 ? 'warn' : '')}</td><td class="tabular">${n(c.n)}건</td><td class="tabular">${n(c.users)}명</td><td class="tabular nw small">${hm(c.last)}</td></tr>`).join('')
    || '<tr><td colspan="5" class="muted">이 날 기록된 오류가 없습니다.</td></tr>';
  const recent = M.rows.slice(0, 100).map(r => `<tr><td class="tabular nw">${hm(r.t)}</td><td>${esc(r.name)}</td><td class="small">${esc(r.device || '')}</td><td class="small"><span class="muted">${esc(r.method)}</span> ${esc(r.path)}</td><td>${chip(String(r.status), r.status >= 500 ? 'bad' : '')}</td><td class="small"><b>${esc(r.code)}</b> ${esc(r.message)}</td></tr>`).join('');
  return `${dayBar()}<div class="small mb">${esc(md(M.day))} · 오류 ${chip(n(M.total) + '건')} ${M.server_errors ? chip('서버 오류 ' + M.server_errors + '건', 'bad') : chip('서버 오류 없음', 'ok')} <span class="muted">4xx 는 입력·권한·규칙 오류, 5xx 는 서버 오류입니다. 요청 내용과 토큰은 저장하지 않습니다.</span></div>
    <table class="dtbl"><thead><tr><th>오류 코드</th><th>상태</th><th>건수</th><th>영향 사용자</th><th>마지막</th></tr></thead><tbody>${codes}</tbody></table>
    ${recent ? `<div class="bold small mt mb">최근 기록 (최대 100건)</div><table class="dtbl"><thead><tr><th>시각</th><th>사용자</th><th>기기</th><th>요청</th><th>상태</th><th>코드·메시지</th></tr></thead><tbody>${recent}</tbody></table>` : ''}`;
}

function accessHtml() {
  const body = M.rows.map(r => `<tr><td><b>${esc(r.name)}</b></td><td class="small muted">${esc({ owner: '소유자', admin: '전사 관리자', org_admin: '조직 관리자', member: '직원' }[r.role] || r.role)}</td>
    <td class="tabular">${r.first ? hm(r.first) : '-'}</td><td class="tabular">${r.last ? hm(r.last) : '-'}</td><td class="small">${r.devices.map(d => chip(d)).join(' ') || '-'}</td>
    <td class="small muted">${r.first ? '' : '접속 없음'}</td></tr>`).join('');
  return `${dayBar()}<div class="small mb">${esc(md(M.day))} · 접속 ${chip(M.connected + '명', 'ok')} / 전체 ${M.total}명 <span class="muted">하루 기준 최초·마지막 접속 시각(로그인한 상태의 화면·API 요청 기준, 1분 단위)</span></div>
    <table class="dtbl"><thead><tr><th>직원</th><th>권한</th><th>최초 접속</th><th>마지막 접속</th><th>기기</th><th></th></tr></thead><tbody>${body}</tbody></table>`;
}

function aiHtml() {
  const t = M.total;
  const body = M.rows.map(r => `<tr><td><b>${esc(r.name)}</b></td><td class="tabular">${n(r.calls)}</td><td class="tabular">${n(r.in)} <span class="muted">잔여 ${r.in_pct}%</span></td><td class="tabular">${n(r.out)} <span class="muted">잔여 ${r.out_pct}%</span></td><td class="tabular"><b>${n(r.in + r.out)}</b></td>
    <td class="small muted">${Object.entries(r.by).map(([k, v]) => `${KIND[k] || k} ${v.n}회 (${n(v.in)}/${n(v.out)})`).join(' · ') || '-'}</td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">이 날 AI 사용 기록이 없습니다.</td></tr>';
  return `${dayBar()}<div class="small mb">${esc(md(M.day))} · 전체 ${chip(n(t.calls) + '회')} 입력 <b>${n(t.in)}</b> · 출력 <b>${n(t.out)}</b> 토큰 <span class="muted">사람당 하루 입력 ${n(M.in_limit)} · 출력 ${n(M.out_limit)}. 둘 중 하나라도 채우면 그 사람은 다음 호출부터 일반 챗봇. 잔여 %는 남은 비율입니다.</span></div>
    <table class="dtbl"><thead><tr><th>직원</th><th>호출</th><th>입력 토큰</th><th>출력 토큰</th><th>합계</th><th>호출 종류별</th></tr></thead><tbody>${body}</tbody></table>`;
}

export function html() {
  const tabs = `<div class="tabs-l3" role="tablist" aria-label="로그 메뉴">${SUBS.map(([k, l]) => `<button class="tab ${sub === k ? 'on' : ''}" role="tab" aria-selected="${sub === k}" data-act="mon-sub" data-id="${k}">${l}</button>`).join('')}</div>`;
  const loading = sub !== 'audit' && !M ? skel(8, 'table') : '';
  const view = loading || (sub === 'audit' ? auditHtml() : sub === 'errors' ? errorsHtml() : sub === 'access' ? accessHtml() : aiHtml());
  return `${tabs}<section class="pane scroll">${view}</section>`;
}

export async function act(a, el) {
  if (a === 'mon-sub') { sub = el.dataset.id; M = null; return; }
  if (a === 'mon-day') { const d = +el.dataset.d; day = d === 0 ? null : addDays(day, d); return; }
  return false;
}
export function change(el) { if (el.dataset.monDay && el.value) { day = el.value; return 'reload'; } }
export const crumb = () => [SUBS.find(x => x[0] === sub)[1]];
export function reset() { sub = 'audit'; day = null; M = null; }
