/**
 * 설정 > AI·MCP 연결 > 홈택스 매입·매출 (소유자 + 소유자가 지정한 담당자): 팝빌 홈택스 수집 API 연결, 연결 확인, 인증서 등록 창, 자동 갱신, 담당자 지정.
 * 비밀키는 서버가 암호화해 저장하고 끝 4자리만 돌려준다. 홈택스 인증서·계정은 이 화면에서 받지 않는다(팝빌 창에서 등록).
 */
import { del, get, post, put } from '../../core/api.js';
import { toast } from '../../core/toast.js';
import { chip, esc } from '../../core/util.js';

let D = null, form = null, pick = '';
export const reset = () => { D = null; form = null; pick = ''; };
const blank = () => ({ link_id: D.link_id, secret: '', corp: D.corp, user_id: D.user_id, test: D.test, every: D.every, since: D.since, on: D.connected ? D.on : true });
export async function load() { D = await get('/tax/config'); if (!D.connected && !form) form = blank(); }
const corpNo = c => (/^\d{10}$/.test(c || '') ? `${c.slice(0, 3)}-${c.slice(3, 5)}-${c.slice(5)}` : c || '');
const when = t => (t && t.length > 10 ? `${+t.slice(5, 7)}/${+t.slice(8, 10)} ${t.slice(11, 16)}` : t || '-');

/** [지금 가져오기]: 오래 걸리면 이어 부른다. 끝난 상태를 돌려준다(대시보드도 같이 쓴다). */
export async function sync() {
  let r = await post('/tax/sync', {});
  for (let i = 0; r.running && i < 20; i++) { await new Promise(x => setTimeout(x, 1500)); r = await post('/tax/sync', { again: true }); }
  toast(r.last_error ? '가져오기 실패: ' + r.last_error.message : r.running ? '아직 가져오는 중입니다. 자동 갱신이 이어서 받습니다.' : `가져왔습니다. 새 세금계산서 ${r.new}건`);
  return r;
}

const fld = (k, label, attrs = '', help = '') => `<div><label class="lbl" for="tx-${k}">${label}</label><input id="tx-${k}" class="fld" data-txf="${k}" value="${esc(form[k] || '')}" autocomplete="off" ${attrs}>${help ? `<div class="small muted">${help}</div>` : ''}</div>`;
function formHtml() {
  return `<div class="grid2">
    ${fld('link_id', '링크아이디(LinkID)', '', '팝빌(링크허브) 연동 신청 후 받은 값')}
    ${fld('secret', '비밀키(SecretKey)', `type="password" placeholder="${D.secret_tail ? '저장됨 ····' + esc(D.secret_tail) + ' (바꿀 때만 입력)' : ''}"`, '암호화해 저장하고 끝 4자리만 보여 줍니다')}
    ${fld('corp', '사업자등록번호', 'inputmode="numeric" placeholder="000-00-00000"', '매입·매출을 가져올 우리 회사')}
    ${fld('user_id', '팝빌 아이디(선택)', '', '팝빌에 담당자가 여러 명일 때만')}
    ${fld('since', '가져오기 시작일', 'type="date"', '이 날짜 이후 국세청에 전송된 세금계산서부터')}
    <div><label class="lbl" for="tx-every">자동 갱신 간격</label><select id="tx-every" class="sel" style="width:100%" data-txf="every">${[1, 3, 6, 12, 24].map(h => `<option value="${h}" ${h === form.every ? 'selected' : ''}>${h}시간마다</option>`).join('')}</select></div></div>
    <div class="row mt" style="gap:1rem"><label class="small"><input type="checkbox" data-txf="on" ${form.on ? 'checked' : ''}> 자동 갱신 켜기</label>
      <label class="small"><input type="checkbox" data-txf="test" ${form.test ? 'checked' : ''}> 팝빌 테스트 환경(실제 자료 아님)</label></div>
    <div class="row mt"><button class="btn btn-p" data-act="tx-save">저장</button>${D.connected ? '<button class="btn" data-act="tx-cancel">취소</button>' : ''}</div>`;
}
function stateHtml() {
  const t = D.tested;
  return `<table class="dtbl"><tbody>
    <tr><th>사업자등록번호</th><td>${esc(corpNo(D.corp))} ${D.test ? chip('테스트 환경', 'warn') : ''}</td></tr>
    <tr><th>링크아이디 · 비밀키</th><td>${esc(D.link_id)} · ····${esc(D.secret_tail)}</td></tr>
    <tr><th>자동 갱신</th><td>${D.on ? `${D.every}시간마다 · 다음 ${esc(when(D.next))}` : chip('꺼짐', 'warn')}</td></tr>
    <tr><th>마지막 갱신</th><td>${esc(when(D.last_ok))} · 저장된 세금계산서 ${D.count.toLocaleString('ko-KR')}건${D.running ? ' ' + chip('가져오는 중') : ''}</td></tr></tbody></table>
    ${D.last_error ? `<div class="warn-box mt" role="alert"><b>마지막 갱신 실패</b> (${esc(when(D.last_error.at))}) ${esc(D.last_error.message)}</div>` : ''}
    ${t ? `<div class="mt small"><b>연결 확인</b> ${esc(when(t.at))}<ul style="margin:.2rem 0;padding-left:1.1rem">${t.steps.map(s => `<li>${esc(s.name)} ${chip(s.ok ? '정상' : '확인 필요', s.ok ? 'ok' : 'bad')} ${esc(s.message)}</li>`).join('')}</ul></div>` : ''}
    <div class="row mt" style="flex-wrap:wrap"><button class="btn btn-p" data-act="tx-test">연결 확인</button><button class="btn" data-act="tx-cert">홈택스 인증 등록</button>
      <button class="btn" data-act="tx-sync">지금 가져오기</button><button class="btn" data-act="tx-edit">설정 변경</button>
      <button class="btn btn-d" data-act="tx-off" data-confirm="홈택스 연결을 해제할까요? 저장된 키는 지워지고, 이미 받은 세금계산서는 남습니다.">연결 해제</button></div>`;
}
function managers() {
  const on = D.users.filter(u => u.on), off = D.users.filter(u => !u.on);
  return `<section class="pane mt"><div class="bold mb">매입·매출 담당자 ${chip('소유자 전용')}</div>
    <div class="small muted mb">담당자는 이 화면에서 홈택스 연결을 설정하고, 대시보드의 매입·매출과 세금계산서 상세를 볼 수 있습니다. 전사 관리자는 지정하지 않아도 조회는 할 수 있습니다(연결 설정은 불가).</div>
    ${on.map(u => `<div class="row mb" style="gap:.5rem"><b>${esc(u.name)}</b><span class="small muted grow">${esc(u.email)}</span><button class="btn btn-d tiny" data-act="tx-mgr" data-id="${esc(u.id)}" data-on="0" data-confirm="${esc(u.name)}님의 매입·매출 담당을 해제할까요?">해제</button></div>`).join('') || '<div class="small muted mb">지정된 담당자가 없습니다.</div>'}
    <div class="row"><select class="sel" id="tx-pick" aria-label="담당자로 지정할 직원"><option value="">직원 선택</option>${off.map(u => `<option value="${esc(u.id)}" ${pick === u.id ? 'selected' : ''}>${esc(u.name)} (${esc(u.email)})</option>`).join('')}</select>
      <button class="btn" data-act="tx-mgr" data-on="1">담당자로 지정</button></div></section>`;
}
export function html() {
  if (!D) return '';
  return `<section class="pane"><div class="row mb"><div class="bold grow">홈택스 매입·매출 연결</div>${D.connected ? chip('연결 설정됨', 'ok') : chip('연결 안 됨', 'warn')}</div>
    <div class="small muted mb">홈택스 전자세금계산서(매출·매입)를 <b>팝빌 홈택스 수집 API</b>로 가져와 대시보드 › 매입/매출에 자동으로 반영합니다. 팝빌 이용 요금은 팝빌 계정에 청구됩니다.</div>
    ${D.connected ? '' : `<ol class="small muted mb" style="margin-top:0;padding-left:1.2rem"><li>팝빌 개발자센터에서 연동 신청 → 링크아이디·비밀키 받기</li><li>우리 회사를 그 링크아이디의 연동회원으로 가입</li><li>아래에 입력하고 [저장] → [홈택스 인증 등록]에서 부서사용자 계정 또는 공동인증서 등록</li><li>[연결 확인] → [지금 가져오기]</li></ol>`}
    ${form ? formHtml() : stateHtml()}</section>${D.is_owner ? managers() : ''}`;
}

/** 팝빌 창(주소는 30초만 유효). 클릭하자마자 빈 창을 열어 두어야 팝업 차단에 걸리지 않는다. */
export async function openPopup(path) {
  const w = globalThis.open('about:blank', '_blank', 'width=1000,height=800');
  try {
    const { url } = await post(path, {});
    if (w) { w.opener = null; w.location.replace(url); } else toast('팝업이 차단되었습니다. 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.');
  } catch (e) { w?.close(); throw e; }
}

export async function act(a, el) {
  if (a === 'tx-edit') { form = blank(); return false; }
  if (a === 'tx-cancel') { form = null; return false; }
  if (a === 'tx-save') { D = await put('/tax/config', form); form = null; toast('저장했습니다. [연결 확인]으로 확인하세요.'); return false; }
  if (a === 'tx-test') { D = await post('/tax/config/test', {}); toast(D.tested.ok ? '연결이 정상입니다.' : '확인이 필요한 항목이 있습니다.'); return false; }
  if (a === 'tx-cert') { await openPopup('/tax/config/cert-url'); return false; }
  if (a === 'tx-sync') { await sync(); return; }
  if (a === 'tx-off') { D = await del('/tax/config'); form = blank(); toast('연결을 해제했습니다.'); return false; }
  if (a === 'tx-mgr') {
    const id = el.dataset.id || pick;
    if (!id) { toast('직원을 선택하세요.'); return false; }
    D = await post('/tax/managers/' + encodeURIComponent(id), { on: el.dataset.on === '1' }); pick = '';
    return false;
  }
  return false;
}
function set(el) {
  const k = el.dataset.txf;
  if (k && form) form[k] = el.type === 'checkbox' ? el.checked : k === 'every' ? +el.value : el.value;
}
export const input = set;
export function change(el) { if (el.id === 'tx-pick') pick = el.value; else set(el); }
