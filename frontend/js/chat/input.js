/**
 * 입력창 보조: 명령어 자동완성 목록, 자동 높이, 빠른 입력 칩.
 * 구현 시점: Phase 2
 */
import { esc } from '../core/util.js';
import { CMDS } from './cmddefs.js';

export const popItems = v => (v.startsWith('/') && !/\s/.test(v) ? CMDS.filter(c => c[0].startsWith(v)) : []);
export const popHtml = v => popItems(v).map((c, i) => `<button class="${i === 0 ? 'on' : ''}" data-act="chat-pick" data-cmd="${c[0]}"><b>${c[0]}</b><span class="muted">${esc(c[1])}${c[2] ? '' : ' (예정)'}</span></button>`).join('');

export function autosize(el) {
  if (!el) return;
  el.style.height = 'auto';
  const max = Math.max(120, Math.round((globalThis.innerHeight || 600) * 0.4));      // 글이 길어지면 화면 높이의 40%까지 늘린다(v4.52)
  el.style.height = Math.min(el.scrollHeight + 2, max) + 'px';
  el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
}

/** 하위 메뉴: [표시, 입력할 명령, 바로 실행]. 휴가는 날짜가 필요해서 입력창에만 채운다. */
export const CHIP_MENUS = {
  punch: [
    ['출근', '/출근', true], ['퇴근', '/퇴근', true], ['직출근', '/직출근', true], ['직퇴근', '/직퇴근', true], ['외근', '/외근', true],
    ['자동 출퇴근', '/자동출퇴근', true],
  ],
  leave: [
    ['연차', '/연차 ', false], ['오전반차', '/오전반차 ', false], ['오후반차', '/오후반차 ', false], ['보상휴가', '/연차 보상 ', false],
  ],
};

/** 사용 방법 예시에서 고르는 시연. 값은 demo.play 의 키. */
export const EXAMPLE_ITEMS = [
  ['출근', 'in'], ['퇴근', 'out'], ['직출근', 'dirIn'], ['직퇴근', 'dirOut'],
  ['연차', 'annual'], ['오전반차', 'am'], ['오후반차', 'pm'], ['보상휴가', 'comp'], ['연장', 'ot'],
  ['캘린더', 'cal'], ['투두', 'todo'], ['PJT', 'pjt'], ['경비', 'exp'],
];

const chipBtn = (label, attrs, cls = '', disabled = false) => `<button class="btn${cls ? ' ' + cls : ''}" style="flex:none" data-act="chat-chip" ${disabled ? 'disabled' : ''} ${attrs}>${esc(label)}</button>`;
const MENU_LABEL = { punch: '출퇴근', leave: '휴가', examples: '사용 방법 예시' };

/** open: 'punch' | 'leave' | 'examples' | null. 출퇴근·휴가·사용 예시는 한 버튼이 하위 동작을 연다. */
export function chipsHtml(open) {
  const lock = open === 'examples';
  const main = [
    chipBtn('출퇴근', `data-menu="punch" aria-expanded="${open === 'punch'}"`, '', lock),
    chipBtn('휴가', `data-menu="leave" aria-expanded="${open === 'leave'}"`, '', lock),
    chipBtn('연장', `data-cmd="/연장 " title="시간을 이어서 입력하세요. 예: /연장 2"`, '', lock),
    chipBtn('경비', `data-example="exp" title="모아 둔 리스트에서 체크한 항목만 경비로 전환합니다. 영수증은 선택입니다"`, '', lock),
    chipBtn('캘린더', `data-cmd="/캘린더" data-send="1" title="캘린더는 준비 중입니다"`, '', lock),
    chipBtn('투두', `data-cmd="/투두" data-send="1" title="투두는 준비 중입니다"`, '', lock),
    chipBtn('PJT', `data-cmd="/PJT" data-send="1" title="PJT수행·등록·완료 탭 안내"`, '', lock),
    chipBtn('사용 예시', `title="사용 방법 예시" data-menu="examples" aria-expanded="${open === 'examples'}"`, 'chip-end'),
  ].join('');
  const items = open === 'examples'
    ? EXAMPLE_ITEMS.map(([label, id]) => chipBtn(label, `data-example="${esc(id)}"`)).join('')
    : (CHIP_MENUS[open] || []).map(([label, cmd, send]) => chipBtn(label, `data-cmd="${esc(cmd)}"${send ? ' data-send="1"' : ''}`)).join('');
  const sub = items
    ? `<div class="m-chip-sub" role="group" aria-label="${MENU_LABEL[open] || ''}">${items}</div>`
    : '';
  return `<div class="m-chips">${main}</div>${sub}`;
}
