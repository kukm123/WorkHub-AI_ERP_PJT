/**
 * PJT 방 [사용 방법] 시연(v4.79) — my AI 의 '사용 예시'처럼 모달 안의 대화로 연출한다.
 *  [사용 방법]·/도움말 → 모달: 기능 목록(내 역할로 가능한지 · 예시 [입력해 보기]) → [▶ 시연 보기]
 *  → 입력칸에 글자가 써지고 → 전송 → 카드가 올라오고 → 버튼이 눌리고(PM 승인 등) → 결과 안내.
 * 시연 메시지는 이 모듈 목록에만 있고, 공유 대화방·서버에는 아무것도 남기지 않는다.
 * 이름·예산 숫자는 지금 프로젝트(d)의 값을 빌려 쓴다(PM·투입 인력·재료/장비비 잔여).
 * 구현 시점: v4.79
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { nowIso } from '../core/clock.js';
import { addDays, dayOf, hm, md } from '../core/dates.js';
import { kwon } from '../modal/approval-doc.js';
import { DOTS } from './pjtDocs.js';
import { canDo, topics } from './pjtGuide.js';

const STEP = 420, HOLD = 1000;
const D = { open: false, id: null, list: [], typing: '', done: false, run: 0 };
class Stop extends Error { }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const redraw = () => globalThis.dispatchEvent(new Event('wh:render'));
const reduced = () => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
async function wait(ms) {
  const r = D.run;
  await sleep(reduced() ? Math.min(ms, 250) : ms);
  if (r !== D.run || !D.open) throw new Stop();
}
let seq = 0;
function add(m) { m.id = 'pd' + (++seq); m.t = nowIso(); D.list.push(m); paint(); return m; }
const won = n => Number(n || 0).toLocaleString('ko-KR') + '원';

export const isOpen = () => D.open;
export function openPicker() { D.run++; Object.assign(D, { open: true, id: null, list: [], typing: '', done: false }); }
export function close() { D.run++; Object.assign(D, { open: false, id: null, list: [], typing: '', done: false }); }
export const back = openPicker;

// ---------- 그리기 ----------
const AV = { me: null, bot: ['#2f4156', '봇'], ai: ['#5b4a8a', 'AI'], pm: ['#1f6f5c', 'PM'] };
function row(m) {
  if (m.kind === 'system') return `<div class="row" style="justify-content:center;padding:.4rem 1rem"><div class="sys">${esc(m.text)}</div></div>`;
  if (m.kind === 'typing') return `<div class="mrow"><div class="avatar" style="background:${AV[m.who]?.[0] || '#2f4156'}" aria-hidden="true">${AV[m.who]?.[1] || '봇'}</div><div class="mcol"><div class="bubble muted">입력 중${DOTS}</div></div></div>`;
  const mine = m.who === 'me';
  const name = mine ? '' : m.who === 'ai' ? '에이전트 · ' : m.who === 'pm' ? `${esc(m.name || 'PM')} · ` : '워크 허브 · ';
  const body = m.kind === 'card' ? m.html() : `<div class="bubble" style="white-space:pre-wrap;word-break:break-word">${esc(m.text)}</div>`;
  const av = mine ? '' : `<div class="avatar" style="background:${AV[m.who]?.[0] || '#2f4156'}" aria-hidden="true">${AV[m.who]?.[1] || '봇'}</div>`;
  return `<div class="mrow ${mine ? 'mine' : ''}">${av}<div class="mcol"><div class="small muted" style="margin-bottom:.15rem">${name}${hm(m.t)}</div>${body}</div></div>`;
}
function paint() {
  const log = document.getElementById('pd-log');
  if (!log) return;
  log.innerHTML = D.list.map(row).join('');
  const f = document.getElementById('pd-foot');
  if (f) f.innerHTML = footHtml();
  log.scrollTop = log.scrollHeight;
}
const paintFoot = () => { const f = document.getElementById('pd-foot'); if (f) f.innerHTML = footHtml(); };
const footHtml = () => D.done
  ? `<div class="grow small muted">시연이 끝났습니다. 방에는 아무것도 올라가지 않았습니다.</div><button class="btn" data-act="pd-back">기능 목록</button><button class="btn" data-act="pd-replay">↻ 다시 보기</button><button class="btn btn-p" data-act="pd-close">닫기</button>`
  : `<div class="fld demo-inp${D.typing ? '' : ' muted'}" aria-hidden="true">${D.typing ? esc(D.typing) + '<span class="caret"></span>' : '메시지 · / 명령어 · @에이전트'}</div><button class="btn btn-p" disabled aria-hidden="true" tabindex="-1">전송</button>`;

function pickerHtml(d) {
  const role = d.my_role || '열람';
  return `<div class="pd-pick"><div class="small muted mb">기능을 고르면 이 화면 안에서 실제 사용 순서대로 시연합니다(방에는 올라가지 않음). 내 역할: <b>${esc(role)}</b></div>
    ${topics(d).map(t => {
      const c = canDo(d, t.need);
      const ex = (t.ex || []).filter(() => c.ok && d.can_chat).map(([cmd]) => `<button class="btn tiny" data-act="pjt-try" data-cmd="${esc(cmd)}" title="입력창에 채우기(보내지 않음)">${esc(cmd)} 입력해 보기</button>`).join('');
      return `<div class="g-card"><div class="row" style="justify-content:space-between;flex-wrap:nowrap;gap:.5rem"><b>${t.icon} ${esc(t.title)}</b>
        <span class="chip ${c.ok ? 'ok' : 'bad'}">${c.ok ? '내 역할로 가능' : esc(c.why)}</span></div>
        <div class="small muted mt pd-sum">${esc(t.short || '')}</div><details class="small mt"><summary class="muted">자세히</summary>${t.body}</details>
        <div class="row mt" style="gap:.35rem;flex-wrap:wrap"><button class="btn btn-p" data-act="pd-play" data-id="${t.id}">▶ 시연 보기</button>${ex}</div></div>`;
    }).join('')}</div>`;
}

/** 모달 HTML(PJT 화면 맨 끝에 붙는다) */
export function modalHtml(d) {
  if (!D.open || !d) return '';
  const t = D.id ? topics(d).find(x => x.id === D.id) : null;
  const head = t ? `${t.icon} ${t.title}` : '이 방에서 할 수 있는 일';
  return `<div class="sheet-back" data-act="pd-close" aria-hidden="true"></div>
  <div class="demo-view" role="dialog" aria-modal="true" aria-label="PJT 사용 방법 ${esc(head)}">
    <div class="sheet-head">${t ? '<button class="btn" data-act="pd-back" aria-label="기능 목록으로">←</button>' : '<span class="avatar" style="background:#2f4156" aria-hidden="true">봇</span>'}
      <div class="grow" style="min-width:0"><div class="bold trunc">사용 방법 · ${esc(head)}</div><div class="small muted trunc">${t ? '연출 화면 · 실제로 올라가지 않습니다' : esc(d.project.code + ' · ' + d.project.name)}</div></div>
      <button class="btn" data-act="pd-close" data-esc="1" aria-label="사용 방법 닫기">✕</button></div>
    ${t ? `<div id="pd-log" class="demo-log" role="log" aria-live="polite">${D.list.map(row).join('')}</div><div id="pd-foot" class="demo-foot">${footHtml()}</div>`
      : `<div class="demo-log" style="padding:.7rem">${pickerHtml(d)}</div>`}</div>`;
}

// ---------- 연출 도구 ----------
async function me(text) {
  if (!reduced()) {
    const step = Math.max(1, Math.ceil(text.length / 26));
    for (let i = step; i < text.length; i += step) { D.typing = text.slice(0, i); paintFoot(); await wait(34); }
  }
  D.typing = text; paintFoot(); await wait(280);
  D.typing = '';
  add({ who: 'me', kind: 'text', text });
}
async function say(who, text, name) {
  const t = add({ who, kind: 'typing' });
  await wait(Math.min(1000, 420 + text.length * 4));
  D.list = D.list.filter(x => x !== t);
  return add({ who, kind: 'text', text, name });
}
const sys = text => add({ kind: 'system', text });
const card = (who, html) => add({ who, kind: 'card', html });
const beat = ms => wait(ms ?? STEP);
/** 버튼이 눌리는 모습: 잠깐 강조한 뒤 상태를 바꾼다 */
async function press(s, key) { await wait(HOLD); s.pressing = key; paint(); await wait(650); s.pressing = ''; }
const btn = (s, key, label, primary = false) => `<button class="btn ${primary ? 'btn-p' : ''} ${s?.pressing === key ? 'pd-press' : ''}" tabindex="-1" aria-hidden="true">${label}</button>`;

// ---------- 장면 ----------
function ctxOf(d) {
  const today = dayOf(nowIso());
  const roster = d.roster || [];
  const pm = roster.find(r => r.role === 'PM')?.name || 'PM';
  const mate = roster.find(r => r.role !== 'PM')?.name || S.user?.name || '담당자';
  let mat = (d.budget || []).find(b => b.k === 'mat') || (d.budget || [])[0] || { name: '재료/장비비', left: 50_000_000, alloc: 80_000_000 };
  if (!(mat.left >= 6_000_000)) mat = { ...mat, left: 11_000_000 };   // 시연 발주(600만)가 음수 잔액이 되지 않도록 연출용 잔액
  return { today, pm, mate, mat, due: md(addDays(today, 10)), due2: md(addDays(today, 3)) };
}

const SCENES = {
  chat: async (d, c) => {
    await beat(); await me('/스레드 인프라 기술 논의');
    await beat(); sys('스레드 생성 · # 인프라 기술 논의');
    await beat(); await me('DB 이중화 방식은 이번 주 안에 결정해요.');
    await beat();
    const s = { done: false, pressing: '' };
    card('bot', () => `<div class="card"><div class="card-k">말풍선에 마우스를 올리면</div><div class="small">DB 이중화 방식은 이번 주 안에 결정해요.</div>
      <div class="row mt">${s.done ? '<span class="chip ok">할일로 등록됨 · 칸반 반영</span>' : btn(s, 'reg', '할일로 등록')}</div></div>`);
    await press(s, 'reg'); s.done = true; paint();
    await beat(); sys(`할일 등록 · DB 이중화 방식은 이번 주 안에 결정해요.`);
  },
  task: async (d, c) => {
    await beat(); await me(`/할일 @${c.mate} 배포 체크리스트 작성 ~${c.due}`);
    await beat();
    const s = { st: 'todo', pressing: '' };
    const ST = { todo: '할일', doing: '진행중', done: '완료' };
    const html = () => `<div class="card"><div class="card-k">할일 · 칸반 반영됨</div><div class="bold">배포 체크리스트 작성</div>
      <div class="row mt"><span class="chip">담당 ${esc(c.mate)}</span><span class="chip">마감 ${esc(c.due)}</span><span class="chip ${s.st === 'done' ? 'ok' : s.st === 'doing' ? 'warn' : ''}">${ST[s.st]}</span></div>
      <div class="row mt">${s.st === 'todo' ? btn(s, 'go', '진행 시작', true) : s.st === 'doing' ? btn(s, 'fin', '완료 처리', true) + btn(s, 'back', '되돌리기') : btn(s, 're', '다시 열기')}</div></div>`;
    card('bot', html);
    await press(s, 'go'); s.st = 'doing'; paint();
    sys('상태 변경 · 배포 체크리스트 작성 : 할일 → 진행중');
    await press(s, 'fin'); s.st = 'done'; paint();
    sys('상태 변경 · 배포 체크리스트 작성 : 진행중 → 완료');
  },
  order: async (d, c) => {
    await beat(); await me('/발주');
    await beat();
    const f = { item: '', qty: '', price: '', state: '', pressing: '' };
    const amount = () => (+f.qty || 0) * (parseInt(String(f.price).replace(/\D/g, ''), 10) || 0) * (String(f.price).includes('만') ? 10000 : 1);
    const form = () => `<div class="card po-form" style="margin:0"><b>🧾 발주 요청</b>
      <div class="small muted mt">품목</div><div class="fld">${esc(f.item || '직접 입력')}</div>
      <div class="po-grid mt"><div><div class="small muted">예산 항목</div><div class="fld">${esc(c.mat.name)}</div></div>
        <div><div class="small muted">수량</div><div class="fld">${esc(f.qty)}</div></div><div><div class="small muted">단가(원)</div><div class="fld">${esc(f.price)}</div></div></div>
      <div class="po-sum"><div class="row" style="justify-content:space-between"><span class="small muted">발주 금액</span><b class="num">${amount() ? won(amount()) : '-'}</b></div>
        <div class="row small" style="justify-content:space-between"><span class="muted">${esc(c.mat.name)} 사용 가능</span><span class="num">${kwon(c.mat.left)}</span></div>
        <div class="row small" style="justify-content:space-between"><span class="muted">이 발주 후</span><b class="num" style="color:var(--ok)">${amount() ? kwon(c.mat.left - amount()) : '-'}</b></div></div>
      <div class="row mt" style="justify-content:flex-end">${f.state ? '<span class="chip ok">발주서를 올렸습니다</span>' : btn(f, 'ok', '확인 · 발주서 올리기', true)}</div></div>`;
    card('bot', form);
    for (const [k, v] of [['item', '개발 서버'], ['qty', '2'], ['price', '300만']]) {
      await beat(300);
      for (let i = 1; i <= v.length; i++) { f[k] = v.slice(0, i); paint(); await wait(90); }
    }
    await press(f, 'ok'); f.state = 'sent'; paint();
    await beat();
    const o = { st: '요청', pressing: '' };
    const steps = () => `<div class="steps">${['발주 요청', '승인·예산 차감', '입고 완료'].map((n, k) => `<span class="step ${k <= ['요청', '승인완료', '입고완료'].indexOf(o.st) ? 'on' : ''}">${n}</span>`).join('')}</div>`;
    const doc = () => `<div class="card"><div class="card-k">발주서</div><div class="po-doc"><table><tbody>
      <tr><th>품목</th><td class="bold">개발 서버</td></tr><tr><th>수량 × 단가</th><td class="num">2개 × 3,000,000원</td></tr>
      <tr><th>발주 금액</th><td class="bold num">6,000,000원</td></tr><tr><th>예산 항목</th><td>${esc(c.mat.name)}</td></tr>
      <tr><th>요청</th><td>${esc(S.user?.name || '나')}</td></tr>${o.st !== '요청' ? `<tr><th>PM 승인</th><td>${esc(c.pm)}</td></tr>` : ''}</tbody></table></div>${steps()}
      <div class="row mt">${o.st === '요청' ? btn(o, 'ap', '승인 · 예산 차감', true) + btn(o, 'rj', '반려') : o.st === '승인완료' ? btn(o, 'rc', '입고 처리', true) : '<span class="chip ok">입고 완료</span>'}</div></div>`;
    card('bot', doc);
    await beat(); sys(`PM(${c.pm})에게 승인 요청이 갔습니다`);
    await press(o, 'ap'); o.st = '승인완료'; paint();
    sys(`발주 승인 · 개발 서버 600만원 → ${c.mat.name} 차감 (잔여 ${kwon(c.mat.left - 6_000_000)})`);
    await press(o, 'rc'); o.st = '입고완료'; paint();
    sys('입고 완료 · 개발 서버');
  },
  stage: async (d, c) => {
    if (d.stage_type === 'quant') {
      await beat(); await me('(오른쪽 정보 패널 · 정량형 실적에 120 입력)');
      await beat(); sys('실적 입력 · 누적 120 (달성률 60%)');
      return;
    }
    await beat(); await me('/단계');
    await beat();
    const g = { st: '대기', pressing: '' };
    const items = [['미완료 할일', 2, false], ['입고 대기 발주', 0, true], ['예산 80% 초과 항목', 0, true]];
    const html = () => `<div class="card"><div class="card-k">단계 게이트 · ${esc(d.project.phase || '현재 단계')} → 다음 단계</div>
      ${items.map(([l, n, ok]) => `<div class="row" style="justify-content:space-between"><span class="small">${l}</span><span class="row"><span class="num small">${n}건</span><span class="chip ${ok ? 'ok' : 'warn'}">${ok ? '충족' : '미충족'}</span></span></div>`).join('')}
      <div class="row mt">${g.st === '대기' ? btn(g, 'ap', '조건부 승인 · 미충족 이월', true) + btn(g, 'no', '보완 요청') : '<span class="chip ok">단계 전환 완료</span>'}</div></div>`;
    card('bot', html);
    await beat(); sys(`PM(${c.pm})이 점검 결과를 보고 결정합니다`);
    await press(g, 'ap'); g.st = '승인'; paint();
    sys('단계 전환 · 조건부 승인 (미충족 2건 이월 기록)');
  },
  doc: async (d, c) => {
    await beat(); sys('📎 견적서.pdf 를 대화창에 끌어다 놓음');
    await beat();
    const u = { title: '', st: '', pressing: '' };
    const panel = () => `<div class="card doc-up" style="margin:0"><b>📕 문서 업로드</b><div class="small muted mt">견적서.pdf · 1.2MB</div>
      <div class="row mt" style="flex-wrap:nowrap"><div class="fld grow">${esc(u.title) || '<span class="muted">문서 제목</span>'}</div>
      ${u.st === 'up' ? `<button class="btn btn-p" disabled><span class="spin sm btn-spin"></span>업로드 중${DOTS}</button>` : u.st === 'done' ? '<span class="chip ok">올렸습니다</span>' : btn(u, 'up', '업로드', true)}</div>
      <label class="small mt row"><input type="checkbox" checked disabled> AI 처리(텍스트 앞부분만 외부 AI 로 요약)</label></div>`;
    card('me', panel);
    const title = '개발 서버 견적서(대한유통)';
    for (let i = 1; i <= title.length; i += 2) { u.title = title.slice(0, i); paint(); await wait(70); }
    u.title = title;
    await press(u, 'up'); u.st = 'up'; paint();
    await beat(900); u.st = 'done'; paint();
    const f = { st: 'doing' };
    const fc = () => `<div class="card"><div class="row"><b>📕 ${esc(title)}</b><span class="grow"></span><span class="chip ${f.st === 'doing' ? 'warn' : 'ok'}">${f.st === 'doing' ? '처리 중' + DOTS : '완료'}</span></div>
      <div class="small muted">견적서.pdf · ${esc(S.user?.name || '나')}</div>
      ${f.st === 'doing' ? `<div class="small muted mt doc-doing"><span class="spin sm"></span>텍스트(md) 변환 → 300자 요약 중${DOTS}</div>`
        : '<div class="small mt">대한유통이 제출한 개발 서버 2대 견적서로 총액은 600만원(부가세 별도)이며, 납기는 발주 후 2주, 유지보수 1년 무상 조건입니다.</div><div class="row mt"><span class="btn tiny">원본·md 보기</span><span class="btn tiny">원본 받기</span></div>'}</div>`;
    card('bot', fc);
    await beat(1800); f.st = 'done'; paint();
    sys('문서 처리 완료 · 개발 서버 견적서(대한유통) · md 변환 · 300자 요약 등록');
  },
  agent: async (d, c) => {
    await beat(); await me('@에이전트 예산 소진 현황 알려줘');
    await beat();
    const rows = (d.budget || []).slice(0, 4).map(b => `<div class="small"><b>${esc(b.name)}</b><span class="muted"> · ${b.pct ?? 0}% (${kwon(b.spent || 0)} / ${kwon(b.alloc || 0)})</span></div>`).join('');
    card('ai', () => `<div class="card"><div class="card-k">에이전트 · ${esc(d.my_role || '열람')} 권한으로 조회 · 쓰기는 제안만</div><div class="bold">예산 소진 현황</div>${rows || '<div class="small muted">예산 항목 없음</div>'}</div>`);
    await beat(HOLD); await me(`@에이전트 로그 수집기 점검 할일 등록해줘 ~${c.due2}`);
    await beat();
    const p = { st: '대기', pressing: '' };
    card('ai', () => `<div class="card"><div class="card-k">에이전트 · 쓰기는 제안만</div><div class="prop"><div class="row"><b class="small">제안 · 할일 등록</b><span class="chip ${p.st === '대기' ? 'warn' : 'ok'}">${p.st === '대기' ? '아직 실행되지 않음' : '실행됨'}</span></div>
      <div class="small">로그 수집기 점검</div><div class="small muted">담당 미지정 · 마감 ${esc(c.due2)}</div>
      <div class="row mt">${p.st === '대기' ? btn(p, 'ap', '승인하고 등록', true) + btn(p, 'rj', '반려') : '<span class="chip ok">할일 등록됨</span>'}</div></div></div>`);
    await beat(); sys(`제안은 PM(${c.pm})이 승인해야 실제로 등록됩니다`);
    await press(p, 'ap'); p.st = '실행됨'; paint();
    sys('할일 등록 · 로그 수집기 점검 (에이전트 제안 승인)');
  },
  panel: async (d, c) => {
    await beat(); await me('(오른쪽 [정보] 버튼)');
    await beat();
    const rows = (d.budget || []).slice(0, 4).map(b => `<div class="small row" style="justify-content:space-between"><span>${esc(b.name)}</span><span class="num">${b.pct ?? 0}% · 잔여 ${kwon(b.left || 0)}</span></div>`).join('');
    card('bot', () => `<div class="card"><div class="card-k">오른쪽 정보 패널</div><div class="bold small">승인 대기</div><div class="small muted">발주 · 제안 · 단계 전환이 여기 모입니다</div>
      <div class="bold small mt">예산(눈금 = 80%)</div>${rows}<div class="bold small mt">그 밖에</div><div class="small muted">구매 계획 · 구매/발주 현황 · 투입 인력(투입율·M/M) · 칸반 · 내 권한</div></div>`);
  },
  close: async (d, c) => {
    await beat(); await say('bot', '새 프로젝트는 [PJT등록] 탭에서 예산 결의서를 상신하고, 결재가 끝나면 이 방이 열립니다.');
    await beat(); await say('bot', `끝난 프로젝트는 PM(${c.pm})이 [PJT완료] 탭에서 완료 조건 점검 → 정산 → 완료 보고를 상신하고, 승인되면 이 방은 읽기 전용으로 보관됩니다.`);
  },
};
const CLOSER = {
  chat: '스레드로 주제를 나누고, 말풍선은 [할일로 등록]으로 바로 할일이 됩니다.',
  task: '/할일 @담당 내용 ~마감 — 담당·마감은 선택. 카드 버튼으로 상태를 바꿉니다.',
  order: '/발주 또는 [발주] 버튼 → 양식에서 고르고 입력 → 발주서 → PM 승인 시 예산 차감. 잔여를 넘으면 확인할 수 없습니다.',
  stage: '단계 전환은 점검 카드를 보고 PM이 승인(조건부 이월)하거나 보완을 요청합니다.',
  doc: '문서는 서버에서 md 로 바꾸고, AI 처리를 켜면 앞부분만 외부 AI 로 300자 요약합니다. 민감한 문서는 AI 처리를 끄세요.',
  agent: '@에이전트는 읽기와 제안만 합니다. 제안은 PM이 승인해야 등록됩니다.',
  panel: '좁은 화면에서는 위의 [정보] 버튼으로 엽니다.',
  close: '등록·완료는 각 탭에서 결재로 처리합니다.',
};

/** 기능 하나를 모달 안 대화로 재생 */
export async function play(id, d) {
  if (!d || !SCENES[id]) return;
  D.run++;
  Object.assign(D, { open: true, id, list: [], typing: '', done: false });
  const run = D.run;
  redraw();
  try {
    await wait(300);
    await SCENES[id](d, ctxOf(d));
    await beat();
    sys(CLOSER[id] || '');
    D.done = true;
    paint();
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
  } finally {
    if (run === D.run && !D.open) D.list = [];
  }
}
export const replay = d => play(D.id, d);
