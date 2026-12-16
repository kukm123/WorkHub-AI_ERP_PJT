/**
 * 좌측 채널 목록: 개인 채널(my AI)·1:1 방, PJT 채널(PJT수행 탭으로 이동).
 * 구현 시점: Phase 2
 */
import { esc } from '../core/util.js';

export function html(user, panel, open, dm) {
  const d = panel.day;
  const st = d ? (d.open ? `${d.open.t.slice(11, 16)} ${d.open.kind_name}` : '출근 전/퇴근') : '';
  const rooms = (dm?.rooms || []).map(r => `<button class="item ${dm.active === r.peerId ? 'on' : ''}" data-act="dm-open" data-id="${esc(r.peerId)}" ${dm.active === r.peerId ? 'aria-current="page"' : ''}><span style="min-width:0"><span class="block">${esc(r.label)}</span><span class="sub">${r.unread ? `<b class="t-accent">새 메시지 ${r.unread}건</b>` : r.last_t ? '마지막 ' + esc(String(r.last_t).slice(5, 10).replace('-', '/')) + ' ' + esc(String(r.last_t).slice(11, 16)) : '대화 없음'}</span></span></button>`).join('');
  return `<aside class="m-left ${open ? 'open' : ''}" aria-label="채널 목록">
    <div class="side-top"><div class="grow" style="min-width:0"><div class="bold" style="font-size:1rem">워크 허브</div><div class="small side-muted">${esc(user.name)}${st ? ' · ' + esc(st) : ''}</div></div><button type="button" class="side-fold" data-act="side-fold" aria-label="사이드바 접기" title="사이드바 접기">‹</button></div>
    <div class="grp">개인 채널</div>
    <button class="item ${dm?.active ? '' : 'on'}" data-act="dm-home" ${dm?.active ? '' : 'aria-current="page"'}><span style="min-width:0"><span class="block">my AI</span><span class="sub">근태 · 일반업무 · 경비</span></span></button>
    <button class="item" data-act="dm-invite" aria-expanded="${dm?.inviting ? 'true' : 'false'}"><span style="min-width:0"><span class="block">1:1 초대</span><span class="sub">조직원과 1:1 · 모든 기기에 실시간</span></span></button>
    ${dm?.inviteHtml || ''}
    ${rooms}
    <div class="grp">PJT 채널</div>
    <button class="item" data-act="page" data-id="pjt"><span style="min-width:0"><span class="block">프로젝트 방 열기</span><span class="sub">할일 · 발주 · 예산 · 단계 · @에이전트</span></span></button>
  </aside>`;
}
