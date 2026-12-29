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
await shot('reg-375', 375);
await vp(1400);
await click('[data-act="reg-submit"]');
t = await text();
if (t.includes('결재 중')) { await clickIf('[data-act="doc-open"]'); await click('[data-act="doc-ok"]'); await clickIf('[data-dlg="yes"]'); await sleep(800); }   // 수퍼관리자 전결 확인창
t = await text();
ok(t.includes('BR-2026-') && t.includes('승인'), '상신 → 문서번호 · 승인(프로젝트 개설)');
// ---------- 2. 375px: 결의서 인건비 산정 표 · 결재 문서함 ----------
await click('[data-act="reg-tab"][data-id="mine"]');
if (!(await ev(`!!document.querySelector('#reg-prev, .doc')`))) { }
if (!(await ev(`!!document.querySelector('.dtbl.dt')`))) await clickIf('[data-act="doc-open"]');
await vp(375);
const tb = await ev(`(()=>{const tbls=[...document.querySelectorAll('.dtbl.dt')].filter(x=>x.innerText.includes('기준 월 투입금')); const tbl=tbls[tbls.length-1]; if(!tbl) return null; const row=[...tbl.rows].find(r=>r.cells[0]?.textContent==='한대표');
  const one = c => c.getClientRects().length === 1 && c.getBoundingClientRect().height < 34;
  const th = [...tbl.rows[0].cells].pop(); const wrap = tbl.parentElement;
  return {name: one(row.cells[0]), rank: one(row.cells[2]), cost: one(row.cells[6]), costTxt: row.cells[6].textContent, thFull: th.scrollWidth <= th.clientWidth + 1, scroll: wrap.scrollWidth > wrap.clientWidth, wrapIn: wrap.getBoundingClientRect().right <= innerWidth + 1};})()`);
ok(tb && tb.name && tb.rank && tb.cost && tb.costTxt === '2,500,000원' && tb.thFull && tb.scroll && tb.wrapIn, `375px 인건비 산정 표: 이름·직급·금액 한 줄, '인건비' 머리글 다 보임, 표는 가로 스크롤 (${JSON.stringify(tb)})`);
const ib = await ev(`(()=>{const td=document.querySelector('.dtbl td.ttl'); if(!td) return null; const b=td.closest('tr').querySelector('[data-act="doc-open"]'); const wrap=td.closest('.tscroll');
  return {w: td.getBoundingClientRect().width, lines: Math.round(td.getBoundingClientRect().height / parseFloat(getComputedStyle(td).lineHeight || 18)), btn: b.scrollWidth <= b.clientWidth + 1, wrapIn: wrap.getBoundingClientRect().right <= innerWidth + 1, scroll: wrap.scrollWidth >= wrap.clientWidth};})()`);
ok(ib && ib.w >= 170 && ib.btn && ib.wrapIn, `375px 결재 문서함: 제목 칸 최소 폭(글자 단위 세로 줄 없음), [열기] 다 보임 (${JSON.stringify(ib)})`);
await ev(`[...document.querySelectorAll('.dtbl.dt')].filter(x=>x.innerText.includes('기준 월 투입금')).pop()?.scrollIntoView({block:'center'})`);
await shot('reg-labor-375', 375);
await ev(`document.querySelector('.dtbl td.ttl')?.scrollIntoView({block:'center'})`);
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
await shot('pjt-right');
// ---------- 4. myAI 조회(AI 없음 → 화면 규칙) ----------
await click('[data-act="page"][data-id="my"]');
await sleep(500);
await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value='참여 중인 프로젝트 상태 알려줘'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150);
await ev(`document.querySelector('[data-act="chat-send"]').click()`); await sleep(3000);
t = await text();
ok(t.includes('총비용 3,068,182원') && t.includes('실제 집행 비용 568,182원') && t.includes('M/M') && t.includes('예산 결의'), 'myAI PJT 조회: 총비용·실제 집행·투입 인력 M/M·결재 문서');

ok(errors.length === 0, '화면 오류 없음 ' + errors.join(' / '));
console.log(`\n${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
