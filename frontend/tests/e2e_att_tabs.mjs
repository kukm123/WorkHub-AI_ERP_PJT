// v5.6f 휴대폰 업무 탭 안의 탭(일정투두·근태·경비) E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
// 사용: 새 데이터 + ANTHROPIC_API_KEY= + DEV_CLOCK=2026-11-27T09:00:00+09:00 로 서버를 띄운 뒤
//   node frontend/tests/e2e_att_tabs.mjs http://localhost:8000/ [스크린샷폴더]   (브라우저 경로 EDGE_PATH)
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9393', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9393/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

// ---------- 휴대폰: 업무 안의 탭 ----------
let t;
await login('u_me');
await vp(375);
await click('[data-act="page"][data-id="att"]'); await sleep(800);
const vis = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0;})()`);
const secVis = () => ev(`(()=>{const v=s=>{const e=document.querySelector(s); return !!e && e.getClientRects().length>0;}; return {tabs: v('.att-tabs'), cal: v('#cal-pane'), todo: v('.todo-pane'), week: v('[data-sec="att"].pane'), exp: v('[data-sec="exp"]'), head: v('.mb2[data-sec="att"]'), over: document.documentElement.scrollWidth > innerWidth + 1, on: document.querySelector('.att-tabs .tab.on')?.textContent};})()`);
let s = await secVis();
ok(s.tabs && s.on === '일정투두' && s.cal && s.todo && !s.week && !s.exp && !s.head && !s.over, `375px 업무: [일정투두][근태][경비] 탭, 처음엔 캘린더·투두만 (${JSON.stringify(s)})`);
ok(JSON.stringify(await ev(`[...document.querySelectorAll('.att-tabs .tab')].map(b=>b.textContent)`)) === JSON.stringify(['일정투두', '근태', '경비']), '탭 순서: 일정투두 · 근태 · 경비');
await shot('att-cal', 375);
await vp(375); await click('[data-act="att-sec"][data-id="att"]');
s = await secVis();
t = await ev(`[...document.querySelectorAll('[data-sec="att"]')].filter(e=>e.getClientRects().length).map(e=>e.innerText).join(' ')`);
ok(s.on === '근태' && !s.cal && !s.todo && s.week && !s.exp && s.head && t.includes('주간 근무시간') && t.includes('초과근무') && t.includes('연차') && !s.over, `[근태] → 근태 요약·주간 근무시간·초과근무·휴가만 (${JSON.stringify(s)})`);
await shot('att-att', 375);
await vp(375); await click('[data-act="att-sec"][data-id="exp"]');
s = await secVis();
ok(s.on === '경비' && !s.cal && !s.week && s.exp && (await ev(`document.querySelector('[data-sec="exp"]').innerText`)).includes('my 경비') && !s.over, `[경비] → my 경비만 (${JSON.stringify(s)})`);
await shot('att-exp', 375);
await vp(375); await click('[data-act="page"][data-id="my"]'); await click('[data-act="page"][data-id="att"]'); await sleep(500);
ok((await secVis()).on === '경비', '다른 탭에 갔다 와도 고른 영역 유지');
await ev(`(()=>{const b=document.createElement('button'); b.dataset.act='page'; b.dataset.id='att'; b.dataset.sec='att'; b.id='x-go'; document.body.appendChild(b);})()`);
await click('#x-go'); await sleep(400);
ok((await secVis()).on === '근태', '주간 근태 카드의 [캘린더/근태로 이동] → 근태 탭으로');
await vp(1400); await sleep(400);
await click('[data-act="att-sec"][data-id="cal"]');
s = await secVis();
const cg = await ev(`(()=>{const c=document.querySelector('#cal-pane').getBoundingClientRect(), t=document.querySelector('.todo-pane').getBoundingClientRect(); return {side: Math.abs(c.top - t.top) < 4 && t.left > c.right - 4};})()`);
ok(s.tabs && s.on === '일정투두' && s.cal && s.todo && !s.week && !s.exp && !s.head && cg.side, `PC 업무: 탭 있음, [일정투두] 캘린더·투두 나란히 (${JSON.stringify({...s, ...cg})})`);
await shot('att-cal-pc', 1400);
await click('[data-act="att-sec"][data-id="att"]');
s = await secVis();
const cols = await ev(`getComputedStyle(document.querySelector('.att-quad')).gridTemplateColumns.split(' ').length`);
ok(s.on === '근태' && !s.cal && s.week && !s.exp && s.head && cols === 3, `PC 1400px [근태] → 근태만, 주간·초과근무·휴가 3열(빈 칸 없음) (${JSON.stringify(s)} cols ${cols})`);
await shot('att-att-pc', 1400);
await vp(1000);
ok(await ev(`getComputedStyle(document.querySelector('.att-quad')).gridTemplateColumns.split(' ').length`) === 2 && (await secVis()).tabs, '1000px [근태]: 2열, 탭 그대로');
await vp(1400);
await click('[data-act="att-sec"][data-id="exp"]');
s = await secVis();
const ew = await ev(`document.querySelector('[data-sec="exp"]').getBoundingClientRect().width`);
ok(s.on === '경비' && s.exp && !s.week && !s.cal && ew <= 44 * 16 + 1, `PC [경비] → my 경비만, 폭 44rem 이내 (${JSON.stringify(s)} w ${ew})`);
await shot('att-exp-pc', 1400);

ok(errors.length === 0, '화면 오류 없음 ' + errors.join(' / '));
console.log(`\n${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
