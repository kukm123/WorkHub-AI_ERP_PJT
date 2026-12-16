/**
 * 사업장·거래처 등록(지도에서 선택 + 반경 설정).
 * - 사업장: 출근/퇴근 허용 반경(일반·시차 근무는 이 안에서만 출퇴근). 변경은 소유자만.
 * - 거래처(외근지): 이 반경 안에서 기록한 외근은 '등록 외근지'로 처리된다. 관리자·소유자가 관리.
 * 구현 시점: Phase 2
 */
import { del, patch, post } from '../../core/api.js';
import { pickPlace } from '../../core/mapPicker.js';
import { S, isOwner } from '../../core/state.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';
import { SET } from './common.js';

export async function load() { /* 설정은 admin/index 가 갱신 */ }

const others = skip => [
  ...SET.data.sites.filter(s => s.id !== skip).map(s => ({ lat: s.lat, lng: s.lng, r: s.r, name: '사업장 · ' + s.name, color: '#718096' })),
  ...SET.data.clients.filter(c => c.id !== skip).map(c => ({ lat: c.lat, lng: c.lng, r: c.r, name: '거래처 · ' + c.name, color: '#6b46c1' })),
];
const coord = x => `${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}`;

export function html() {
  const s = SET.data, own = isOwner(S.user), ro = own ? '' : 'disabled';
  const siteRows = s.sites.map(x => `<tr><td class="nw"><b>${esc(x.name)}</b></td><td class="small addr">${esc(x.addr || '-')}</td><td class="small tabular nw">${coord(x)}</td><td class="tabular nw">${x.r}m</td><td class="small muted nw">${x.assigned}명</td>
    <td class="nw"><button class="btn" data-act="site-edit" data-modal="1" data-id="${x.id}" ${ro}>지도에서 수정</button> <button class="btn btn-d" data-act="site-del" data-id="${x.id}" ${ro || x.assigned || s.sites.length < 2 ? 'disabled' : ''} data-confirm="사업장 '${esc(x.name)}'을(를) 삭제할까요?">삭제</button></td></tr>`).join('');
  const clientRows = s.clients.map(x => `<tr><td class="nw"><b>${esc(x.name)}</b></td><td class="small addr">${esc(x.addr || '-')}</td><td class="small tabular nw">${coord(x)}</td><td class="tabular nw">${x.r}m</td>
    <td>${x.active === false ? chip('사용 안 함', 'bad') : chip('사용', 'ok')}</td>
    <td class="nw"><button class="btn" data-act="client-edit" data-modal="1" data-id="${x.id}">지도에서 수정</button> <button class="btn" data-act="client-toggle" data-id="${x.id}" data-on="${x.active === false ? 1 : 0}">${x.active === false ? '사용' : '중지'}</button>
    <button class="btn btn-d" data-act="client-del" data-id="${x.id}" data-confirm="거래처 '${esc(x.name)}'을(를) 삭제할까요? 이미 기록된 외근은 그대로 남습니다.">삭제</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">등록된 거래처가 없습니다.</td></tr>';
  return `<section class="pane scroll"><div class="row mb"><div class="bold grow">사업장 (출근·퇴근 반경)</div><button class="btn btn-p" data-act="site-add" data-modal="1" ${ro}>+ 사업장 추가 (지도에서 선택)</button></div>
    <div class="small muted mb">일반·시차 근무자는 소속 사업장의 반경 안에서만 출근·퇴근할 수 있습니다. 반경 밖에서는 직출근·직퇴근만 가능하며 관리자 확인 대기가 됩니다.${own ? '' : ' (변경은 소유자만 가능)'}</div>
    <table class="dtbl"><thead><tr><th>사업장명</th><th>주소</th><th>좌표</th><th>반경</th><th>배정</th><th></th></tr></thead><tbody>${siteRows}</tbody></table></section>
   <section class="pane scroll"><div class="row mb"><div class="bold grow">거래처 (외근지)</div><button class="btn btn-p" data-act="client-add" data-modal="1">+ 거래처 추가 (지도에서 선택)</button></div>
    <div class="small muted mb">등록된 거래처의 반경 안에서 <b>외근</b>을 기록하면 그 거래처의 외근으로 처리됩니다. 사업장 반경 밖이라도 거래처 안에서 출근·퇴근을 누르면 외근으로 기록하도록 안내합니다.
     등록되지 않은 곳의 외근은 '미등록 외근지' 태그가 붙어 근태 확인 목록에 표시됩니다(기록은 막지 않습니다).</div>
    <table class="dtbl"><thead><tr><th>거래처명</th><th>주소</th><th>좌표</th><th>반경</th><th>상태</th><th></th></tr></thead><tbody>${clientRows}</tbody></table></section>`;
}

export async function act(a, el) {
  const s = SET.data, id = el.dataset.id;
  if (a === 'site-add' || a === 'site-edit') {
    const cur = a === 'site-edit' ? s.sites.find(x => x.id === id) : null;
    const r = await pickPlace({ title: cur ? '사업장 수정' : '사업장 추가', nameLabel: '사업장명', name: cur?.name, lat: cur?.lat, lng: cur?.lng, r: cur?.r ?? 300, addr: cur?.addr || '', others: others(id), maxR: 2000 });
    if (!r) return false;
    if (cur) await patch('/admin/sites/' + id, r); else await post('/admin/sites', r);
    toast(cur ? '사업장을 수정했습니다.' : '사업장을 추가했습니다.');
  } else if (a === 'site-del') { await del('/admin/sites/' + id); toast('삭제했습니다.'); }
  else if (a === 'client-add' || a === 'client-edit') {
    const cur = a === 'client-edit' ? s.clients.find(x => x.id === id) : null;
    const r = await pickPlace({ title: cur ? '거래처 수정' : '거래처 추가', nameLabel: '거래처명', name: cur?.name, lat: cur?.lat, lng: cur?.lng, r: cur?.r ?? 200, addr: cur?.addr || '', others: others(id), color: '#6b46c1', maxR: 2000 });
    if (!r) return false;
    if (cur) await patch('/admin/clients/' + id, r); else await post('/admin/clients', r);
    toast(cur ? '거래처를 수정했습니다.' : '거래처를 추가했습니다.');
  } else if (a === 'client-toggle') { await patch('/admin/clients/' + id, { active: el.dataset.on === '1' }); toast('변경했습니다.'); }
  else if (a === 'client-del') { await del('/admin/clients/' + id); toast('삭제했습니다.'); }
  else return false;
}
