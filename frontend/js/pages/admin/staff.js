/**
 * 직원 목록(전체 화면)과 등록·수정(오른쪽에서 밀려 나오는 슬라이드 모달): 인사·출퇴근 정보, 퇴사·정지·해제.
 * 조직 관리자는 담당 조직 직원 목록을 볼 수만 있다(등록·수정 버튼 없음).
 * 구현 시점: Phase 1
 */
import { get, post, put } from '../../core/api.js';
import { ROLE_NAME, ST_NAME, S, isGlobalAdmin } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';
import { SET, defaultHr, hrForm, hrMissing, HR_LABEL } from './common.js';

let list = [], sel = null, form = {}, nw = { name: '', email: '' };     // sel: 수정 중인 직원 id | 'new'(등록) | null(닫힘)

export async function load() {
  list = (await get('/admin/users')).filter(u => u.status === 'active' || u.status === 'suspended');
  if (sel && sel !== 'new' && !list.find(u => u.id === sel)) sel = null;
}
export function reset() { sel = null; form = {}; nw = { name: '', email: '' }; }

function sheet() {
  if (!sel) return '';
  const isNew = sel === 'new', u = isNew ? null : list.find(x => x.id === sel), miss = hrMissing(form);
  const susp = u?.status === 'suspended', locked = !u || u.role === 'owner' || u.id === S.user.id;
  const title = isNew ? '직원 등록' : `${esc(u.name)} 수정`;
  const head = isNew
    ? `<div class="grid2 mb"><div><label class="lbl" for="nw-name">이름</label><input id="nw-name" class="fld" data-nw="name" value="${esc(nw.name)}" maxlength="40"></div>
        <div><label class="lbl" for="nw-email">이메일 (로그인 계정)</label><input id="nw-email" class="fld" type="email" data-nw="email" value="${esc(nw.email)}" placeholder="name@company.kr"></div></div>`
    : `<div class="grid2 mb"><div><label class="lbl" for="nw-name">이름(실명) — 조직도·결재·PJT에 이 이름으로 표시</label><input id="nw-name" class="fld" data-nw="name" value="${esc(nw.name)}" maxlength="40"></div>
        <div><span class="lbl">로그인 계정</span><div class="small" style="padding:.35rem 0">${esc(u.email)}</div></div></div>
       <div class="small muted mb">${chip(ROLE_NAME[u.role], u.role === 'member' ? '' : 'ok')} ${chip(ST_NAME[u.status], u.status === 'active' ? 'ok' : 'bad')}</div>`;
  return `<div class="sheet-back" data-act="staff-close" aria-hidden="true"></div>
   <aside class="sheet" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="sheet-head"><b class="grow">${title}</b><button class="btn" data-act="staff-close" data-esc="1" aria-label="닫기">✕</button></div>
    <div class="sheet-body">${head}<div class="bold small mb">인사·출퇴근 정보</div>${hrForm(form)}
     <div class="small bad-t mt">${miss.length ? '필수 항목: ' + miss.map(k => HR_LABEL[k]).join(', ') : ''}</div>
     ${isNew ? '<div class="small muted mt">등록하면 바로 활성 직원이 됩니다. 이 이메일로 처음 로그인하면 이 정보로 연결됩니다(가입 승인 절차 없음).</div>' : ''}</div>
    <div class="sheet-foot">${isNew ? '<button class="btn btn-p" data-act="staff-create">등록</button>' : '<button class="btn btn-p" data-act="staff-save">저장</button>'}
     <button class="btn" data-act="staff-close">취소</button><span class="grow"></span>
     ${locked ? '' : `<button class="btn ${susp ? '' : 'btn-d'}" data-act="staff-suspend" data-on="${susp ? 0 : 1}" data-confirm="${susp ? '정지를 해제할까요?' : '퇴사·정지 처리하면 즉시 로그아웃되고 업무 화면을 쓸 수 없습니다. 계속할까요?'}">${susp ? '정지 해제' : '퇴사·정지'}</button>`}</div></aside>`;
}

export function html() {
  const g = isGlobalAdmin(S.user);
  const orgName = id => SET.data.orgs.find(o => o.id === id)?.name || '';
  const siteName = id => SET.data.sites.find(s => s.id === id)?.name || '';
  const won = n => (+n > 0 ? Number(n).toLocaleString('ko-KR') + '원' : '<span class="muted">최저시급</span>');
  const ten = t => (t ? `${t.years}년 ${t.months}개월` : '-');
  const nextYear = d => {
    const ny = d?.next_year;
    if (!ny) return '-';
    const a = ny.items.filter(i => i.kind === 'annual'), m = ny.monthly;
    return [a.length ? `<b>${ny.annual}일</b> <span class="muted">${a.map(i => i.date.slice(5).replace('-', '/')).join(', ')}</span>` : '',
      m ? `월차 최대 ${m}일 <span class="muted">(출근율 평가)</span>` : ''].filter(Boolean).join('<br>') || '<span class="muted">없음</span>';
  };
  const rows = list.map(x => {
    const h = x.hr, d = x.detail || {};
    return `<tr><td class="nw"><b>${esc(x.name)}</b><div class="small muted">${esc(x.email)}</div></td>
    <td class="nw tabular">${esc(h.empNo || '-')}<div class="small muted">${esc(h.type || '-')}</div></td>
    <td class="nw">${esc(h.dept || '-')}<div class="small">${esc(h.rank || '')}${d.rank_tenure ? ` <span class="muted" title="${d.rank_tenure.assumed ? '발령일 미입력: 입사일 기준' : '발령일 ' + esc(d.rank_tenure.since)}">(현직급 체류 ${d.rank_tenure.years}년 ${d.rank_tenure.months}월)</span>` : ''}</div></td>
    <td>${esc(x.org_path || orgName(h.org) || '-')}<div class="small muted">${esc(d.site || siteName(h.site))}</div></td>
    <td class="nw">${esc(d.regime || '-')}<div class="small muted">${esc(d.regime_source || '')}</div></td>
    <td class="nw tabular">${esc(h.hire || '-')}<div class="small muted">재직 ${ten(d.tenure)}</div></td>
    <td class="nw tabular small">${won(h.wage)}</td>
    <td class="nw tabular">${d.this_year != null ? `<b>${d.this_year}일</b><div class="small muted">잔여 ${Number(d.balance).toFixed(1)}일</div>` : '-'}</td>
    <td class="small">${nextYear(d)}</td>
    <td class="nw tabular small">${+h.leave ? h.leave + '일' : '-'}</td>
    <td class="nw">${chip(ROLE_NAME[x.role], x.role === 'member' ? '' : 'ok')}<div class="mt">${chip(ST_NAME[x.status], x.status === 'active' ? 'ok' : 'bad')}</div></td>
    <td>${g ? `<button class="btn" data-act="staff-open" data-id="${x.id}">수정</button>` : ''}</td></tr>`;
  }).join('');
  return `<section class="pane scroll"><div class="row mb"><div class="bold grow">직원 목록 <span class="muted small">${list.length}명</span></div>
     ${g ? '<button class="btn btn-p" data-act="staff-new">직원 등록</button>' : ''}</div>
    <div class="small muted mb">올해 배정 = 올해 부여된 연차·월차(자동 부여 기준), 잔여 = 오늘 기준 사용 가능 일수, 내년 배정 예정 = 내년에 부여될 연차(입사 1년 미만은 월차, 출근율 평가). 근로제도 아래는 적용 근거(조직 설정·개별 지정)입니다.</div>
    <table class="dtbl staff-tbl"><thead><tr><th>이름</th><th>사번·고용형태</th><th>부서·직급</th><th>조직·근무지</th><th>근로제도</th><th>입사일·재직</th><th>시급</th><th>올해 배정 연차</th><th>내년 배정 예정</th><th>기초 이월</th><th>권한·상태</th><th></th></tr></thead><tbody>${rows}</tbody></table></section>${sheet()}`;
}

export async function act(a, el) {
  if (a === 'staff-open') { sel = el.dataset.id; const u = list.find(x => x.id === sel); form = defaultHr(u.hr); nw = { name: u.name, email: u.email }; return false; }
  if (a === 'staff-new') { sel = 'new'; form = defaultHr(); nw = { name: '', email: '' }; return false; }
  if (a === 'staff-close') { sel = null; return false; }
  if (a === 'staff-save') {
    const u = await put(`/admin/users/${sel}/hr`, { hr: form, name: nw.name });
    if (u.id === S.user.id) S.user = { ...S.user, name: u.name };          // 내 이름을 바꿨으면 상단 표시도 바로
    toast('저장했습니다.'); sel = null;
  }
  else if (a === 'staff-create') { await post('/admin/users', { name: nw.name, email: nw.email, hr: form }); toast(nw.name + ' 님을 등록했습니다.'); sel = null; }
  else if (a === 'staff-suspend') { await post(`/admin/users/${sel}/suspend`, { on: el.dataset.on === '1' }); toast('처리했습니다.'); sel = null; }
  else return false;
}
export function input(el) { if (el.dataset.hr) form[el.dataset.hr] = el.value; else if (el.dataset.nw) nw[el.dataset.nw] = el.value; }
