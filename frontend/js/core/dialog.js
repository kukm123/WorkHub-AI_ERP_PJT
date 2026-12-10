/**
 * 확인 창(디자인 모달). 브라우저 기본 confirm 을 대신한다(v4.63).
 * confirmDialog(message, { ok, cancel, danger }) → Promise<boolean>
 * - 확인 = true, 취소·Esc·바깥 영역 클릭 = false. 열려 있는 동안 아래 화면 조작은 막힌다.
 * - danger: 삭제·반려·해제처럼 되돌리기 어려운 동작(확인 버튼 빨간색).
 * - 열린 창의 Esc 는 여기서 먼저 처리해 뒤의 슬라이드 창이 같이 닫히지 않게 한다.
 */
import { esc } from './util.js';

export function confirmDialog(message, { ok = '확인', cancel = '취소', danger = false } = {}) {
  return new Promise(resolve => {
    const back = document.createElement('div');
    back.className = 'dlg-back';
    back.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlg-msg">
      <div class="dlg-title">확인해 주세요</div>
      <p class="dlg-msg" id="dlg-msg">${esc(message)}</p>
      <div class="dlg-foot">
        <button type="button" class="btn" data-dlg="no">${esc(cancel)}</button>
        <button type="button" class="btn ${danger ? 'btn-d' : 'btn-p'}" data-dlg="yes">${esc(ok)}</button>
      </div></div>`;
    document.body.appendChild(back);
    const yes = back.querySelector('[data-dlg="yes"]'), no = back.querySelector('[data-dlg="no"]');
    const prev = document.activeElement;
    const close = v => {
      document.removeEventListener('keydown', onKey, true);
      back.remove();
      prev?.focus?.();
      resolve(v);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(false); return; }
      if (e.key === 'Tab') {                                 // 포커스를 이 창 안에서만 돈다
        e.preventDefault(); e.stopImmediatePropagation();
        (document.activeElement === yes ? no : yes).focus();
        return;
      }
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); close(document.activeElement !== no); }
    };
    document.addEventListener('keydown', onKey, true);
    yes.addEventListener('click', () => close(true));
    no.addEventListener('click', () => close(false));
    back.addEventListener('click', e => { if (e.target === back) close(false); });
    (danger ? no : yes).focus();                              // 위험한 동작은 취소에 먼저 포커스
  });
}
