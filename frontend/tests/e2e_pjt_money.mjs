// v5.6 PJT 금액 표기·총비용/실제 집행·M/M·좁은 화면 줄바꿈 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
// 사용: 새 데이터 + ANTHROPIC_API_KEY= + DEV_CLOCK=2026-11-27T09:00:00+09:00 로 서버를 띄운 뒤
//   node frontend/tests/e2e_pjt.mjs http://localhost:8000/ [스크린샷폴더]   (브라우저 경로 EDGE_PATH)
// 서버 데이터를 바꾸므로(결의 승인·완료 처리) 끝나면 데이터를 초기화한다.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9351', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9351/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = []; const dialogs = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Page.javascriptDialogOpening') { dialogs.push(d.params.message); send('Page.handleJavaScriptDialog', { accept: true }); }
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const text = () => ev('document.body.innerText');
const click = async sel => { const ok = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!ok) throw new Error('없음: ' + sel); await sleep(800); };

const clickIf = async sel => { if (await ev(`!!document.querySelector(${JSON.stringify(sel)})`)) await click(sel); };
// 설정 > 관리: 묶음(adm-grp) → 묶음 안 화면(adm-tab). 묶음에 화면이 하나면 화면 탭은 없다
const admTab = async id => { await click(`[data-act="adm-grp"][data-leaves~="${id}"]`); await clickIf(`[data-act="adm-tab"][data-id="${id}"]`); };
const setv = async (sel, v, evn = 'input') => { await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.focus(); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(evn)},{bubbles:true}));})()`); await sleep(350); };
const say = async v => { await setv('#pjt-inp', v); await ev(`document.getElementById('pjt-inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(1000); };
const toastT = () => ev(`document.getElementById('toast').textContent`);
const login = async uid => { if (await ev(`!!document.querySelector('[data-act="logout"]')`)) await click('[data-act="logout"]'); await click(`[data-act="login"][data-uid="${uid}"]`); };
async function shot(name, w = 1400) {
  if (!SHOTS) return;
  if (w >= 600) await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}-${w}.png`), Buffer.from(r.result.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
}
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

await send('Runtime.enable'); await send('Page.enable');
const vp = async w => { await send('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: w < 600 }); await sleep(500); };

await send('Runtime.enable'); await send('Page.enable');
await vp(1400);
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);

// ---------- 1. 등록: 쉼표 입력칸 · 총비용/실제 집행 · M/M ----------
// 한대표(수퍼관리자, 임원급 월 10,000,000원) 혼자 PM 25% · 1개월 + 기타비용 200,000원
//   인건비 2,500,000 · 직접비 2,700,000 → 총액 3,068,182 · 제경비 368,182 · 실제 집행 568,182
await login('u_owner');
await click('[data-act="page"][data-id="reg"]');
await setv('#rg-kind', '제안', 'change');
await setv('#rg-name', '테스트 등록');
await setv('#rg-client', '한국화약');
await setv('#rg-mo', '1');
await setv('#rr-u_owner', '25');
await setv('#rg-etc', '200000');
ok(await ev(`document.getElementById('rg-etc').value`) === '200,000' && await ev(`document.getElementById('rg-etc').type`) === 'text', '기타비용 입력칸: 200000 → 200,000 (쉼표 표시, 글자 입력칸)');
await setv('#rg-out', '1,2a3');
ok(await ev(`document.getElementById('rg-out').value`) === '123', '외주비: 쉼표·글자를 섞어 넣어도 숫자만 읽어 다시 그림');
await setv('#rg-out', '0');
const split = () => ev(`document.getElementById('reg-split').innerText.replace(/\\s+/g,' ')`);
let sp = await split();
ok(sp.includes('총 PJT 투입 비용 3,068,182원') && sp.includes('내부 인건비 2,500,000원 포함') && sp.includes('실제 집행 비용 568,182원') && sp.includes('제경비 포함'), `등록 요약: 총비용과 실제 집행 비용(총비용 − 내부 인건비, 제경비 포함) 따로 (${sp.slice(-140)})`);
let t = await text();
ok(t.includes('10,000,000원') && t.includes('인건비 2,500,000원') && !/[0-9]만원/.test(await ev(`document.querySelector('.grid section.pane').innerText`)), '투입 인력·인건비 칩: 만원 줄임 대신 원 단위 쉼표');
ok(/실제 집행 비용\s+568,182원 \(총비용 3,068,182원 − 내부 인건비 2,500,000원 · 제경비 포함\)/.test(t), '결의서 미리보기: 결의 금액 다음 줄에 실제 집행 비용');
ok(await ev(`[...document.querySelectorAll('#reg-prev .dtbl.dt tr')].some(r => r.cells[0]?.textContent === '한대표' && r.cells[5]?.textContent === '0.25')`), '인건비 산정 표 M/M 0.25 (0.3 으로 반올림하지 않음)');
await click('[data-act="reg-pur-add"]');
await setv('[data-pur="0|price"]', '20000000');
ok(await ev(`document.querySelector('[data-pur="0|price"]').value`) === '20,000,000', '구매 단가 입력칸에도 쉼표');
await click('[data-act="reg-pur-del"]');
// 좁은 화면: 투입 인력 줄
await vp(375);
const lab = await ev(`(()=>{const l=document.querySelector('.ppl-row>label'); const m=l.querySelector('.muted'); return {h:l.getBoundingClientRect().height, mRects:m.getClientRects().length, w:l.getBoundingClientRect().width, nameRects:l.querySelector('b').getClientRects().length};})()`);
ok(lab.mRects === 1 && lab.nameRects === 1 && lab.w > 250, `375px 투입 인력: 이름·직급·부서가 글자 단위로 접히지 않음 (${JSON.stringify(lab)})`);
const incl = await ev(`(()=>{const out=[]; const w=document.createTreeWalker(document.getElementById('reg-split'), NodeFilter.SHOW_TEXT); let n; while((n=w.nextNode())){ let i=-1; while((i=n.data.indexOf('포함', i+1))>=0){ const r=document.createRange(); r.setStart(n,i); r.setEnd(n,i+2); out.push(r.getClientRects().length); } } return out;})()`);
ok(incl.length >= 2 && incl.every(x => x === 1), `375px 등록 요약: '포함'이 글자 단위로 갈라지지 않음 (${JSON.stringify(incl)})`);
await shot('reg-375', 375);
await vp(1400);
await click('[data-act="reg-submit"]');
t = await text();
if (t.includes('결재 중')) { await clickIf('[data-act="doc-open"]'); await click('[data-act="doc-ok"]'); await clickIf('[data-dlg="yes"]'); await sleep(800); }   // 수퍼관리자 전결 확인창
t = await text();
ok(t.includes('BR-2026-') && t.includes('승인'), '상신 → 문서번호 · 승인(프로젝트 개설)');
const docNo = (t.match(/BR-2026-\d{3,5}/) || [''])[0];
// ---------- 2. 375px: 결의서 인건비 산정 표 · 결재 문서함 ----------
await click('[data-act="reg-tab"][data-id="mine"]');
if (!(await ev(`!!document.querySelector('#reg-prev, .doc')`))) { }
if (!(await ev(`!!document.querySelector('.dtbl.dt')`))) await clickIf('[data-act="doc-open"]');
await vp(375);
const tb = await ev(`(()=>{const tbls=[...document.querySelectorAll('.dtbl.dt')].filter(x=>x.textContent.includes('기준 월 투입금')); const tbl=tbls[tbls.length-1]; if(!tbl) return null; const row=[...tbl.rows].find(r=>r.cells[0]?.textContent==='한대표');
  const wrap = tbl.parentElement, cells=[...row.cells];
  const vis = cells.filter(c => c.textContent.trim()).every(c => { const r=c.getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth + 1 && r.left >= 0; });
  return {card: tbl.classList.contains('cardy') && getComputedStyle(tbl.tHead).display === 'none' && getComputedStyle(row).display === 'block', vis, costTxt: row.cells[6].textContent, label: getComputedStyle(row.cells[6], '::before').content, noScroll: wrap.scrollWidth <= wrap.clientWidth + 1, wrapIn: wrap.getBoundingClientRect().right <= innerWidth + 1, docW: document.documentElement.scrollWidth <= innerWidth + 1};})()`);
ok(tb && tb.card && tb.vis && tb.costTxt === '2,500,000원' && tb.label.includes('인건비') && tb.noScroll && tb.wrapIn && tb.docW, `375px 인건비 산정 표: 카드형 — 한 사람이 한 카드, 모든 값이 '머리글 값' 줄로 보이고 가로로 밀 필요 없음 (${JSON.stringify(tb)})`);
const ib = await ev(`(()=>{const td=document.querySelector('.dtbl td.ttl'); if(!td) return null; const tr=td.closest('tr'), wrap=td.closest('.tscroll'); const no=tr.cells[0];
  return {w: td.getBoundingClientRect().width, card: getComputedStyle(tr).display === 'block', noLbl: getComputedStyle(no, '::before').content.includes('문서번호'), noScroll: wrap.scrollWidth <= wrap.clientWidth + 1, wrapIn: wrap.getBoundingClientRect().right <= innerWidth + 1};})()`);
ok(ib && ib.card && ib.w >= 250 && ib.noLbl && ib.noScroll && ib.wrapIn, `375px 결재 문서함: 카드형 — 제목이 카드 폭 그대로, 문서번호·기안자·상태에 머리글, 가로 스크롤 없음 (${JSON.stringify(ib)})`);
const ib2 = await ev(`(()=>{const b=document.querySelector('.dtbl td.ttl .ib-in [data-act="doc-open"]'); if(!b) return null; const r=b.getBoundingClientRect(), w=b.closest('.tscroll').getBoundingClientRect(); return {shown: r.width > 0, inView: r.right <= w.right + 1 && r.left >= w.left - 1, colHidden: getComputedStyle(document.querySelector('.dtbl td.ib-act')).display === 'none'};})()`);
ok(ib2 && ib2.shown && ib2.inView && ib2.colHidden, `375px 결재 문서함: [열기]가 제목 아래에 처음부터 보임 (${JSON.stringify(ib2)})`);
const hint = await ev(`(()=>{const t=[...document.querySelectorAll('.dtbl.dt')].filter(x=>x.textContent.includes('기준 월 투입금')).pop(); const w=t.parentElement, h=w.nextElementSibling; return {more: w.classList.contains('more'), hintShown: !!h && h.classList.contains('tscroll-hint') && getComputedStyle(h).visibility !== 'hidden' && getComputedStyle(h).display !== 'none'};})()`);
ok(!hint.more && !hint.hintShown, `375px 카드형 표: 밀 것이 없으니 '옆으로 밀기' 안내도 없음 (${JSON.stringify(hint)})`);
const small = await ev(`(()=>{const t=[...document.querySelectorAll('.dtbl.dt')].find(x=>!x.classList.contains('cardy')); return t ? getComputedStyle(t.tHead).display : 'none-found';})()`);
ok(small !== 'none', `열이 적은 표(예산 4열)는 카드로 바꾸지 않고 표 그대로 (${small})`);
await ev(`[...document.querySelectorAll('.dtbl.dt')].filter(x=>x.textContent.includes('기준 월 투입금')).pop()?.scrollIntoView({block:'center'})`);
await shot('reg-labor-375', 375);
await vp(375); await ev(`document.querySelector('.dtbl td.ttl')?.scrollIntoView({block:'center'})`);
await shot('reg-inbox-375', 375);
await vp(1400);
// ---------- 3. 수행 창: 총비용/실제 집행, 원 단위, M/M ----------
await clickIf('[data-act="page"][data-id="pjt"][data-pid]');
if (!(await ev(`!!document.querySelector('.m-right')`))) await click('[data-act="page"][data-id="pjt"]');
const pid = await ev(`[...document.querySelectorAll('.m-left .item')].find(b=>b.innerText.includes('테스트 등록'))?.dataset.id`);
ok(!!pid, '수행 창 목록에 새 프로젝트');
if (pid) await click(`[data-act="pjt-open"][data-id="${pid}"]`);
await clickIf('.modal [data-act="modal-close"], [data-act="help-close"]');
const right = () => ev(`document.querySelector('.m-right').innerText.replace(/\\s+/g,' ')`);
let r = await right();
ok(r.includes('총비용') && r.includes('3,068,182원') && r.includes('실제 집행 비용') && r.includes('568,182원') && r.includes('지금까지 집행'), '수행 창 예산: 총비용 · 실제 집행 비용 · 지금까지 집행 따로');
ok(r.includes('0.25 M/M') && r.includes('총 0.25 M/M') && !/[0-9]만원/.test(r), `수행 창: 개인·합계 M/M 0.25 같은 자리, 금액은 원 단위 (${r.slice(r.indexOf("투입 인력"), r.indexOf("투입 인력") + 160)})`);
ok(await ev(`getComputedStyle(document.querySelector('.m-left .item.on .pk-tag') || document.querySelector('.m-left .pk-tag')).color`) !== await ev(`getComputedStyle(document.documentElement).getPropertyValue('--accent')`), '왼쪽 목록 [구분] 글자: 어두운 배경용 밝은 색');
await clickIf('[data-act="pjt-perm"]');
const pm = await ev(`(()=>{const w=document.querySelector('.m-right .tscroll'); if(!w) return null; const s=w.closest('.sec'); return {inPanel: w.getBoundingClientRect().right <= s.getBoundingClientRect().right + 1, scroll: w.scrollWidth >= w.clientWidth};})()`);
ok(pm && pm.inPanel, `권한 그룹표: 패널 안에서 가로 스크롤 (${JSON.stringify(pm)})`);
const pf = await ev(`(()=>{const w=document.querySelector('.m-right .tscroll'); const t=w.querySelector('table'); const last=t.rows[0].cells[t.rows[0].cells.length-1].getBoundingClientRect(); return {fit: t.scrollWidth <= w.clientWidth + 1, lastIn: last.right <= w.getBoundingClientRect().right + 1, head: t.rows[0].cells[t.rows[0].cells.length-1].textContent};})()`);
ok(pf.fit && pf.lastIn && pf.head === '전자결재', `권한 그룹표: 오른쪽 '전자결재' 열까지 처음부터 패널 안에 보임 (${JSON.stringify(pf)})`);
// ---------- 3b. 수행 창 대화: 전송 실패 시 글 유지 · 스크롤 유지 · 이전 대화 ----------
const typeChat = async v => { await ev(`(()=>{const e=document.getElementById('pjt-inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(200); };
await ev(`(()=>{window.__of = window.fetch; window.fetch = (u, o) => (String(u).includes('/messages') && o && o.method === 'POST') ? Promise.resolve(new Response(JSON.stringify({error:{code:'x', message:'테스트용 전송 실패'}}), {status: 500, headers: {'content-type':'application/json'}})) : window.__of(u, o);})()`);
await typeChat('보내다 실패할 글입니다');
await click('[data-act="pjt-send"]');
ok(await ev(`document.getElementById('pjt-inp').value`) === '보내다 실패할 글입니다' && (await toastT()).includes('입력창에 그대로'), `전송 실패: 쓴 글이 입력창에 남고 이유 안내 (${await toastT()})`);
await ev(`window.fetch = window.__of`);
await typeChat('가'.repeat(2001));
await click('[data-act="pjt-send"]');
ok((await ev(`document.getElementById('pjt-inp').value.length`)) === 2001 && (await toastT()).includes('2,000자'), '2000자 넘으면 보내지 않고 글 유지');
await typeChat('');
// 대화 쌓기(API 로 바로) → 위로 올려 보는 중 새 글이 와도 그 자리
await ev(`(async()=>{const api = await import('/js/core/api.js'); for (let i = 0; i < 40; i++) await api.post('/projects/${pid}/messages', {th:'main', text:'쌓는 글 ' + i});})()`);
await click(`[data-act="pjt-open"][data-id="${pid}"]`);
await clickIf('[data-act="pd-close"]');
const atBottom = () => ev(`(()=>{const c=document.getElementById('pjt-chat'); return c.scrollHeight - c.scrollTop - c.clientHeight < 48;})()`);
ok(await atBottom(), '방을 열면 맨 아래');
await ev(`(()=>{const c=document.getElementById('pjt-chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll'));})()`);
await ev(`(async()=>{const api = await import('/js/core/api.js'); await api.post('/projects/${pid}/messages', {th:'main', text:'다른 사람이 쓴 새 글'});})()`);
await sleep(9000);                                                  // 8초 새로고침
const top = await ev(`document.getElementById('pjt-chat').scrollTop`);
ok(top < 40 && await ev(`!!document.querySelector('#pjt-chat .chat-new')`) && (await text()).includes('새 글 1개'), `8초 새로고침: 위에서 보던 자리 유지, [새 글 1개 ↓] 알림 (scrollTop ${top})`);
await click('[data-act="pjt-chat-bottom"]');
ok(await atBottom() && !(await ev(`!!document.querySelector('#pjt-chat .chat-new')`)), '[새 글 ↓] → 맨 아래, 알림 사라짐');
await typeChat('보내면 맨 아래');
await click('[data-act="pjt-send"]');
ok(await ev(`document.getElementById('pjt-inp').value`) === '' && await atBottom(), '전송 성공 → 입력창 비움, 맨 아래');
// 400개보다 앞선 대화
await ev(`(async()=>{const api = await import('/js/core/api.js'); for (let i = 0; i < 380; i++) await api.post('/projects/${pid}/messages', {th:'main', text:'오래된 글 ' + i});})()`);
await click(`[data-act="pjt-open"][data-id="${pid}"]`);
await clickIf('[data-act="pd-close"]');
ok(await ev(`!!document.querySelector('[data-act="pjt-older"]')`), `최근 400개보다 앞선 글이 있으면 [이전 대화 더 보기] (${await ev(`document.querySelector('[data-act="pjt-older"]')?.textContent`)})`);
const n0 = await ev(`document.querySelectorAll('#pjt-chat .mrow').length`);
await ev(`(()=>{const c=document.getElementById('pjt-chat'); c.scrollTop = 0; c.dispatchEvent(new Event('scroll'));})()`);
const firstTxt = await ev(`document.querySelector('#pjt-chat .mrow .bubble')?.textContent`);
await click('[data-act="pjt-older"]');
const n1 = await ev(`document.querySelectorAll('#pjt-chat .mrow').length`);
const keep = await ev(`(()=>{const c=document.getElementById('pjt-chat'); const b=[...c.querySelectorAll('.mrow .bubble')].find(x=>x.textContent===${JSON.stringify(firstTxt)}); const r=b.getBoundingClientRect(), cr=c.getBoundingClientRect(); return r.top >= cr.top - 5 && r.top <= cr.bottom;})()`);
ok(n1 > n0 && (await text()).includes('쌓는 글 0') && keep && !(await ev(`!!document.querySelector('[data-act="pjt-older"]')`)) && !(await ev(`!!document.querySelector('#pjt-chat .chat-new')`)), `[이전 대화 더 보기] → 앞선 글이 붙고 보던 글은 그 자리, 새 글 알림 없음 (${n0} → ${n1})`);
// 앞선 대화를 다 받은 뒤 새 글 5개 → 최근 400개 창에서 밀려난 글도 대화에 남음
const firstWin = await ev(`(async()=>{const api = await import('/js/core/api.js'); const x = await api.get('/projects/${pid}'); return x.msgs[0].text;})()`);
await ev(`(async()=>{const api = await import('/js/core/api.js'); for (let i = 0; i < 5; i++) await api.post('/projects/${pid}/messages', {th:'main', text:'밀어내는 새 글 ' + i});})()`);
await sleep(9000);
const after = await ev(`(()=>{const t=[...document.querySelectorAll('#pjt-chat .mrow .bubble')].map(b=>b.textContent); return {n: t.length, dup: t.length - new Set(t).size, hasFirst: t.includes(${JSON.stringify(firstWin)}), hasNew: t.includes('밀어내는 새 글 4')};})()`);
ok(after.n === n1 + 5 && after.dup === 0 && after.hasFirst && after.hasNew, `앞선 대화를 불러온 뒤 새 글 5개: 밀려난 글('${firstWin}')도 남고 중복 없음 (${JSON.stringify(after)})`);
await ev(`document.querySelector('.m-right .tscroll')?.scrollIntoView({block:'center'})`);
await shot('pjt-right');
// ---------- 3b. v5.7a 기타비용 발주(재료/장비비 0 · 기타비용 200,000원 프로젝트) ----------
await clickIf('.th-bar [data-act="pjt-th"][data-id="main"]');
await click('[data-act="pjt-pick"][data-cmd="/발주"]');
ok(await ev(`document.getElementById('po-cat')?.value`) === 'etc' && await ev(`document.querySelector('#po-cat option:checked')?.textContent`) === '기타비용', '발주 양식 기본 예산 항목: 기타비용(재료/장비비 배정 0)');
await setv('#po-item', '테스트'); await setv('#po-qty', '1'); await setv('#po-price', '300000');
ok(await ev(`document.getElementById('po-ok').disabled`) && (await ev(`document.getElementById('po-sum').innerText`)).includes('넘습니다'), '기타비용 잔여(200,000원)보다 크면 확인 잠김');
await setv('#po-price', '100000');
await click('#po-ok');
t = await text();
ok(!(await ev(`!!document.querySelector('.po-form')`)) && /발주서[\s\S]*테스트/.test(t) && t.includes('기타비용'), '기타비용 100,000원 발주 → 400 없이 방에 발주서 카드(예산 항목 기타비용)');
await click('[data-act="pjt-ord"][data-do="approve"]');
const etcRow = await ev(`[...document.querySelectorAll('.m-right *')].map(e=>e.innerText).find(x=>/^기타비용/.test(x) && x.includes('100,000원 / 200,000원')) || ''`);
ok(!!etcRow, 'PM 승인 → 기타비용 100,000원 차감(100,000원 / 200,000원)');
ok((await text()).includes('기타비용 차감') && (await text()).includes('잔여 100,000원'), '승인 안내: 기타비용 차감 · 잔여 100,000원');
// ---------- 4. myAI 조회(AI 없음 → 화면 규칙) ----------
await click('[data-act="page"][data-id="my"]');
await sleep(500);
await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value='참여 중인 프로젝트 상태 알려줘'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150);
await ev(`document.querySelector('[data-act="chat-send"]').click()`); await sleep(3000);
t = await text();
ok(t.includes('총비용 3,068,182원') && t.includes('실제 집행 비용 568,182원') && t.includes('M/M') && t.includes('예산 결의'), 'myAI PJT 조회: 총비용·실제 집행·투입 인력 M/M·결재 문서');
// v5.6d AI 가 없을 때 문서번호·이름이 든 조회는 그 프로젝트 한 건만
const ask = async q => { const n0 = await ev(`document.querySelectorAll('.mrow .bubble').length`);
  await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(q)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150);
  await ev(`document.querySelector('[data-act="chat-send"]').click()`); await sleep(3000);
  return ev(`(()=>{const b=[...document.querySelectorAll('.mrow .bubble')]; return b.slice(${n0}).map(x=>x.innerText).join(String.fromCharCode(10));})()`); };
let a1 = await ask(`${docNo} 프로젝트 현황 보여줘`);
ok(!!docNo && a1.includes('테스트 등록') && a1.includes('총비용 3,068,182원') && !a1.includes('현장점검 모바일앱') && !a1.includes('현재 PJT'), `AI 없음 · "${docNo} 프로젝트 현황 보여줘" → 그 프로젝트 한 건만 (${a1.slice(0, 120)})`);
a1 = await ask('[제안] 테스트 등록 예산이랑 투입 인력 보여줘');
ok(a1.includes('테스트 등록') && a1.includes('M/M') && a1.includes('예산') && !a1.includes('현장점검 모바일앱') && !a1.includes('현재 PJT'), `AI 없음 · "[제안] 테스트 등록 예산이랑 투입 인력 보여줘" → 한 건만 (${a1.slice(0, 120)})`);
a1 = await ask('BR-2026-99999 현황 보여줘');
ok(a1.includes('찾지 못했습니다') && !a1.includes('현재 PJT'), `없는 문서번호 → 찾지 못함 안내 (${a1.slice(0, 80)})`);
a1 = await ask('PJT-2099-001 현황 알려줘');
ok(a1.includes('찾지 못했습니다'), `없는 PJT 코드 → 찾지 못함 안내 (${a1.slice(0, 80)})`);
// v5.6d 대시보드 PJT 카드도 원 단위
await ev(`(()=>{const b=document.querySelector('[data-act="page"][data-id="dash"]'); if(b) b.click();})()`); await sleep(1500); await clickIf('[data-act="dash-tab"][data-id="pjt"]'); await sleep(800);
const dk = await ev(`(()=>{const s=[...document.querySelectorAll('.dash-card')].find(x=>x.querySelector('h2')?.textContent==='PJT'); return s ? s.innerText : '';})()`);
ok(dk && /[0-9],[0-9]{3}원/.test(dk) && !/[0-9]만원/.test(dk), `대시보드 PJT 카드: 금액이 원 단위 쉼표 (${dk.replace(/\s+/g, ' ').slice(0, 140)})`);

ok(errors.length === 0, '화면 오류 없음 ' + errors.join(' / '));
console.log(`\n${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
