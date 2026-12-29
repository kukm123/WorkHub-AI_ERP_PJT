/**
 * 공통 유틸: HTML 이스케이프, 금액·시간 표시.
 * 구현 시점: Phase 0
 */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const won = n => '₩' + Math.round(n).toLocaleString('ko-KR');
export const meters = m => (m >= 1000 ? (m / 1000).toFixed(1) + 'km' : Math.round(m) + 'm');
export const leaveName = l => (l.unit === 'hours' ? `${l.type} ${l.label || l.hours + '시간'}` : l.unit === 'day' || (!l.unit && l.hours >= 8) ? l.type
  : `${l.type} ${l.half === 'am' || l.unit === 'am' ? '오전반차' : l.half === 'pm' || l.unit === 'pm' ? '오후반차' : '반차'}`);   // v4.98 unit(day|am|pm|hours)
export const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
/** PJT 표시 이름 '[구분] 프로젝트명'(v4.56, HTML 이스케이프 포함). 구분이 없는 예전 PJT 는 이름만 */
/** v5.6d 좁은 화면 카드형 표(.dtbl.cardy): 칸마다 머리글 글자를 data-th 로 붙여, CSS 가 560px 이하에서 한 행을 '머리글 값' 줄로 세운다. */
export function cardify(root = document) {
  for (const t of root.querySelectorAll('table.dtbl.cardy')) {
    const head = [...(t.tHead?.rows[0]?.cells || [])].map(c => c.textContent.trim());
    for (const r of t.tBodies[0]?.rows || []) [...r.cells].forEach((c, i) => { if (!c.hasAttribute('data-th')) c.setAttribute('data-th', head[i] || ''); });
  }
}
/** v5.6b 가로로 넘치는 표 상자(.tscroll) 아래에 '옆으로 밀어 보기' 안내를 붙이고, 끝까지 밀면 숨긴다. 화면을 그릴 때마다 부른다. */
export function markScroll(root = document) {
  cardify(root);
  for (const w of root.querySelectorAll('.tscroll')) {
    const over = w.scrollWidth > w.clientWidth + 2;
    let h = w.nextElementSibling;
    if (!h?.classList.contains('tscroll-hint')) { h = null; }
    if (!over) { h?.remove(); w.classList.remove('more'); continue; }
    w.classList.add('more');
    if (!h) { h = document.createElement('div'); h.className = 'tscroll-hint'; h.setAttribute('aria-hidden', 'true'); h.textContent = '옆으로 밀면 오른쪽 열이 더 있습니다 →'; w.after(h); }
    const end = () => { const at = w.scrollLeft + w.clientWidth >= w.scrollWidth - 2; h.classList.toggle('end', at); w.classList.toggle('more', !at); };
    w.onscroll = end; end();
  }
}
export const pjtTitle = p => (p?.kind ? `<span class="pk-tag">[${esc(p.kind)}]</span> ` : '') + esc(p?.name);
export const chip = (text, kind = '') => `<span class="chip ${kind}">${esc(text)}</span>`;
export const $ = (sel, root = document) => root.querySelector(sel);
export const val = id => { const el = document.getElementById(id); return el ? el.value : ''; };

/** 로딩 표시(v4.47). 전체 화면(첫 접속·탭 이동)은 spinner, 화면 일부(목록·표·캘린더 조회)는 skeleton.
 *  skel(줄 수, 'list'|'table'|'card'|'cal') — 내용 자리에 회색 막대가 반짝이며 '불러오는 중'임을 보여 준다(화면 읽기 프로그램에는 '불러오는 중'). */
export const spinner = (text = '불러오는 중…') => `<div class="spin-wrap" role="status" aria-live="polite"><div class="spin" aria-hidden="true"></div><div class="small muted">${esc(text)}</div></div>`;
export function skel(n = 4, kind = 'list') {
  const bar = w => `<div class="sk sk-bar" style="width:${w}%"></div>`;
  const W = [92, 76, 84, 60, 88, 70, 80, 66];
  let body;
  if (kind === 'table') body = `<div class="sk sk-bar sk-head"></div>` + Array.from({ length: n }, (_, i) => `<div class="sk-row">${[28, 18, 22, 16].map(w => `<div class="sk sk-bar" style="width:${w + (i % 3) * 3}%"></div>`).join('')}</div>`).join('');
  else if (kind === 'cal') body = `<div class="sk sk-bar" style="width:40%"></div><div class="sk-cal">${Array.from({ length: n }, () => '<div class="sk sk-cell"></div>').join('')}</div>`;
  else if (kind === 'card') body = Array.from({ length: n }, () => `<div class="sk-card"><div class="sk sk-bar" style="width:45%"></div>${bar(90)}${bar(70)}</div>`).join('');
  else body = Array.from({ length: n }, (_, i) => bar(W[i % W.length])).join('');
  return `<div class="skel" role="status" aria-busy="true" aria-label="불러오는 중">${body}</div>`;
}
