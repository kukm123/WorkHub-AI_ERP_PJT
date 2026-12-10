// PJT 사용 방법 시연 모달(v4.79) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9352', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9352/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}-${w}.png`), Buffer.from(r.result.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
}
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);

// ---------- 시연 모달 ----------
await login('u_me');
await click('[data-act="page"][data-id="pjt"]');
ok(await ev(`!!document.querySelector('.demo-view .pd-pick')`), '처음 들어오면 시연 모달(기능 목록) 자동으로 열림');
const cards = await ev(`document.querySelectorAll('.pd-pick .g-card').length`);
ok(cards === 8, '기능 카드 8개: ' + cards);
await shot('pd-pick', 1400); await shot('pd-pick', 390);
const nMsg = await ev(`document.querySelectorAll('#pjt-chat .mrow, #pjt-chat .sys').length`);
const waitDone = async (lim = 40000) => { const t0 = Date.now(); while (Date.now() - t0 < lim) { if (await ev(`!!document.querySelector('[data-act="pd-replay"]')`)) return true; await sleep(300); } return false; };
for (const id of ['chat', 'task', 'order', 'stage', 'doc', 'agent', 'panel', 'close']) {
  await click(`[data-act="pd-play"][data-id="${id}"]`);
  if (id === 'order') { await sleep(2600); await shot('pd-order-typing', 420); }
  const done = await waitDone();
  const log = await ev(`document.getElementById('pd-log')?.innerText || ''`);
  ok(done && log.length > 40, `시연 ${id}: 끝까지 재생 (${log.replace(/\s+/g, ' ').slice(-60)})`);
  if (id === 'order') { ok(log.includes('발주서') && log.includes('6,000,000원') && log.includes('입고 완료'), '발주 시연: 양식 → 발주서 → 승인 → 입고'); await shot('pd-order', 1400); await shot('pd-order', 390); }
  if (id === 'doc') await shot('pd-doc', 420);
  await click('[data-act="pd-back"]');
}
ok(await ev(`document.querySelectorAll('#pjt-chat .mrow, #pjt-chat .sys').length`) === nMsg, '시연은 방에 아무것도 올리지 않음');
// 재생 중 닫기 → 멈춤, 다시 열면 목록
await click('[data-act="pd-play"][data-id="order"]');
await sleep(1200);
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(500);
ok(!(await ev(`!!document.querySelector('.demo-view')`)), 'Esc → 재생 중에도 닫힘');
await sleep(1500);
ok(!(await ev(`!!document.querySelector('.demo-view')`)), '닫은 뒤 다시 그려지지 않음(재생 중단)');
await click('[data-act="pjt-guide"]');
ok(await ev(`!!document.querySelector('.pd-pick')`), '[사용 방법] → 기능 목록');
await click('[data-act="pd-play"][data-id="task"]'); await waitDone();
await click('[data-act="pd-replay"]'); await sleep(600);
ok(!(await ev(`!!document.querySelector('[data-act="pd-replay"]')`)) && await ev(`!!document.getElementById('pd-log')`), '[다시 보기] → 처음부터 재생');
await click('[data-act="pd-close"][data-esc]');
await click('[data-act="pjt-guide"]');
await click('[data-act="pjt-try"][data-cmd="/발주"]');
ok(!(await ev(`!!document.querySelector('.demo-view')`)) && await ev(`!!document.querySelector('.po-form')`), '/발주 [입력해 보기] → 모달 닫고 발주 양식');
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
