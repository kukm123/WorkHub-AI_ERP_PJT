/**
 * 입력창 보조: 명령어 자동완성 목록, 자동 높이, 빠른 입력 칩.
 * 구현 시점: Phase 2
 */
import { esc } from '../core/util.js';
import { CMDS, GUIDES, unwrap } from './cmddefs.js';

export const popItems = v => (v.startsWith('/') && !/\s/.test(v) ? CMDS.filter(c => c[0].startsWith(v)) : []);
export const popHtml = v => popItems(v).map((c, i) => `<button class="${i === 0 ? 'on' : ''}" data-act="chat-pick" data-cmd="${c[0]}"><b>${c[0]}</b><span class="muted">${esc(c[1])}${c[2] ? '' : ' (예정)'}</span></button>`).join('');

/** 명령 뒤에 이어 쓸 내용(옅은 글씨). 이미 쓴 항목만 빼고 남은 것은 계속 보여 준다. 못 알아본 말 뒤에도 그대로 둔다. */
export function guideOf(v) {
  const m = unwrap(v).match(/^(\/\S+)(\s*)([\s\S]*)$/), slots = m && GUIDES[m[1]];
  if (!slots) return '';
  let arg = m[3];
  const rest = [];
  for (const [done, text, half, halfText] of slots) {
    if (done.test(arg)) arg = arg.replace(done, ' ');       // '12/2' 의 숫자를 시간으로 다시 세지 않게 지운다
    else if (half?.test(arg)) rest.unshift(halfText);       // 쓰는 중인 항목이 바로 뒤에 이어지게
    else rest.push(text);
  }
  return rest.length ? (/\s$/.test(v) ? '' : ' ') + rest.join(' ') : '';
}
export const guideHtml = v => { const g = guideOf(v); return g ? `<span class="gh-in">${esc(v)}</span><span class="gh">${esc(g)}</span>` : ''; };
export function paintGuide(v) {
  const g = document.getElementById('inp-guide'), t = document.getElementById('inp');
  if (!g) return;
  g.innerHTML = guideHtml(v);
  g.classList.toggle('multi', !!t && t.clientHeight > 60);   // 입력이 두 줄 이상이면 같은 자리에서 줄을 바꿔 이어 보인다
}

export function autosize(el) {
  if (!el) return;
  el.style.height = 'auto';
  const max = Math.max(120, Math.round((globalThis.innerHeight || 600) * 0.4));      // 글이 길어지면 화면 높이의 40%까지 늘린다(v4.52)
  el.style.height = Math.min(el.scrollHeight + 2, max) + 'px';
  el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
}

/** 하위 메뉴: [표시, 넣을 문장, 모드]. true 는 슬래시 명령을 바로 실행, false 는 입력창에만 채운다.
 *  say 는 그 문장을 챗봇에 보내고, fill 은 입력창에 넣고 커서를 앞에 둔다(이름을 먼저 쓰게). */
export const CHIP_MENUS = {
  punch: [
    ['출근', '/출근', true], ['퇴근', '/퇴근', true], ['직출근', '/직출근', true], ['직퇴근', '/직퇴근', true], ['외근', '/외근', true],
    ['자동 출퇴근', '/자동출퇴근', true],
  ],
  leave: [
    ['연차', '/연차 ', false], ['오전반차', '/오전반차 ', false], ['오후반차', '/오후반차 ', false], ['보상휴가', '/연차 보상 ', false],
  ],
  cal: [
    ['내일 등록', '내일 일정 등록', 'say'],
    ['타인 일정', ' 내일 일정', 'fill', '앞에 이름을 적으세요. 예: 김서연 내일 일정'],
  ],
  todo: [
    ['등록', '투두 등록', 'say'],
    ['조회', '내 투두 뭐 남았어', 'say'],
    ['타인 지시', '에게 투두 시켜 줘', 'fill', '앞에 이름을 적으세요. 예: 김서연에게 투두 시켜 줘'],
    ['타인 조회', ' 투두', 'fill', '앞에 이름을 적으세요. 예: 김서연 투두'],
  ],
  exp: [
    ['이달 내역', 'list'],
    ['담기', 'add'],
  ],
  pjt: [
    ['조회', 'lookup'],
    ['신규 등록', 'reg'],
    ['연결', 'run'],
  ],
  stock: [
    ['조회', 'lookup'],
    ['입고', 'in'],
    ['불출', 'out'],
    ['등록', 'reg'],
  ],
};

/** 사용 방법 예시에서 고르는 시연. 값은 demo.play 의 키. */
export const EXAMPLE_ITEMS = [
  ['출근', 'in'], ['퇴근', 'out'], ['직출근', 'dirIn'], ['직퇴근', 'dirOut'],
  ['연차', 'annual'], ['오전반차', 'am'], ['오후반차', 'pm'], ['보상휴가', 'comp'], ['연장', 'ot'],
  ['캘린더', 'cal'], ['투두', 'todo'], ['PJT', 'pjt'], ['재고', 'stock'], ['경비', 'exp'],
];

const caret = '<span class="qcaret" aria-hidden="true"></span>';
const chipBtn = (label, attrs, cls = '', disabled = false) => `<button class="qbtn${cls ? ' ' + cls : ''}" data-act="chat-chip" ${disabled ? 'disabled' : ''} ${attrs}><span class="qlab">${esc(label)}</span>${cls.includes('qbtn-parent') ? caret : ''}</button>`;
const SUB_LABEL = { punch: '출퇴근', leave: '휴가', cal: '캘린더', todo: '투두', exp: '경비', pjt: 'PJT', stock: '재고', examples: '사용 예시', more: '더보기' };
/** 모바일 한 줄 배치:자주 쓰는 출퇴근·휴가·캘린더·투두만 줄에 두고, 나머지는 [더보기] 팝업에서 연다(데스크톱은 그대로 한 줄). */
export const MORE_MENUS = ['exp', 'pjt', 'stock', 'examples'];
const moreOpen = open => open === 'more' || MORE_MENUS.includes(open);
const MORE_ITEMS = () => [
  chipBtn('내 대시보드', `data-say="/대시보드" title="내 근태·휴가·연장·일정·투두·PJT·경비를 한 화면으로"`, 'qsub'),
  chipBtn('연장', `data-cmd="/연장 " title="시간을 이어서 입력하세요. 예: /연장 2"`, 'qsub'),
  chipBtn('경비 ›', `data-menu="exp" title="이달 경비 내역, 결재 문자나 한 줄로 담기"`, 'qsub'),
  chipBtn('PJT ›', `data-menu="pjt" title="현황 조회, PJT등록, PJT수행 연결"`, 'qsub'),
  chipBtn('재고 ›', `data-menu="stock" title="재고 조회, 바코드 입고·불출·등록"`, 'qsub'),
  chipBtn('사용 예시 ›', `data-menu="examples" title="사용 방법 예시"`, 'qsub'),
].join('');
const subAttrs = (cmd, mode, title) => {
  if (mode === 'say') return `data-say="${esc(cmd)}"`;
  if (mode === 'fill') return `data-fill="${esc(cmd)}" data-caret="0" title="${esc(title || '앞에 이름을 적으세요')}"`;
  return `data-cmd="${esc(cmd)}"${mode ? ' data-send="1"' : ''}`;
};

/** open: 'punch' | 'leave' | 'cal' | 'todo' | 'examples' | null. 출퇴근·휴가·캘린더·투두·사용 예시는 한 버튼이 하위 동작을 연다. */
export function chipsHtml(open) {
  const lock = open === 'examples';
  const main = [
    chipBtn('출퇴근', `data-menu="punch" aria-expanded="${open === 'punch'}"`, 'qbtn-parent', lock),
    chipBtn('휴가', `data-menu="leave" aria-expanded="${open === 'leave'}"`, 'qbtn-parent', lock),
    chipBtn('연장', `data-cmd="/연장 " title="시간을 이어서 입력하세요. 예: /연장 2"`, 'chip-sec', lock),
    chipBtn('경비', `data-menu="exp" aria-expanded="${open === 'exp'}" title="이달 경비 내역, 결재 문자나 한 줄로 담기"`, 'qbtn-parent chip-sec', lock),
    chipBtn('캘린더', `data-menu="cal" aria-expanded="${open === 'cal'}" title="내일 일정 등록, 다른 사람 일정 조회"`, 'qbtn-parent', lock),
    chipBtn('투두', `data-menu="todo" aria-expanded="${open === 'todo'}" title="투두 등록·조회, 다른 사람에게 지시"`, 'qbtn-parent', lock),
    chipBtn('PJT', `data-menu="pjt" aria-expanded="${open === 'pjt'}" title="현황 조회, PJT등록, PJT수행 연결"`, 'qbtn-parent chip-sec', lock),
    chipBtn('재고', `data-menu="stock" aria-expanded="${open === 'stock'}" title="재고 조회, 바코드 입고·불출·등록"`, 'qbtn-parent chip-sec', lock),
    chipBtn('사용 예시', `title="사용 방법 예시" data-menu="examples" aria-expanded="${open === 'examples'}"`, 'qbtn-parent chip-end chip-sec'),
    chipBtn('더보기', `title="내 대시보드·연장·경비·PJT·재고·사용 예시" data-menu="more" aria-expanded="${moreOpen(open)}"`, 'qbtn-parent chip-more'),
  ].join('');
  const items = open === 'more' ? MORE_ITEMS() : open === 'examples'
    ? EXAMPLE_ITEMS.map(([label, id]) => chipBtn(label, `data-example="${esc(id)}"`, 'qsub')).join('')
    : open === 'exp'
      ? CHIP_MENUS.exp.map(([label, id]) => chipBtn(label, `data-exp="${esc(id)}"`, 'qsub')).join('')
      : open === 'pjt'
        ? CHIP_MENUS.pjt.map(([label, id]) => chipBtn(label, `data-pjt="${esc(id)}"`, 'qsub')).join('')
        : open === 'stock'
          ? CHIP_MENUS.stock.map(([label, id]) => chipBtn(label, `data-stk="${esc(id)}"`, 'qsub')).join('')
          : (CHIP_MENUS[open] || []).map(([label, cmd, mode, title]) => chipBtn(label, subAttrs(cmd, mode, title), 'qsub')).join('');
  const sub = items
    ? `<div class="m-chip-sub" role="group" aria-label="${SUB_LABEL[open] || ''}"><span class="qsub-k">${esc(SUB_LABEL[open] || '')}</span>${items}</div>`
    : '';
  return `<div class="m-chipbar"><div class="m-chips">${main}</div>${sub}</div>`;
}
