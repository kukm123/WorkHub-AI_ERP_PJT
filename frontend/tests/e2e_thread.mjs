// PJT 스레드 바로 가기 버블(v4.80) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9353', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9353/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

const enter = async () => { await click('[data-act="page"][data-id="pjt"]'); await click('[data-act="pjt-open"][data-id="p_demo1"]'); await clickIf('[data-act="pd-close"][data-esc]'); };
const bar = () => ev(`[...document.querySelectorAll('.th-bar .th-bub')].map(b=>b.innerText.replace(/\s+/g,' ').trim())`);
// 구매 담당이 먼저 방을 한 번 열어 둔다(여기까지는 모두 읽은 상태)
await login('u_fm'); await enter();
ok((await bar()).length >= 2, '서브 스레드가 있으면 대화방 상단에 버블 줄: ' + (await bar()).join(' | '));
ok(!(await ev(`!!document.querySelector('.th-n')`)), '처음 연 방은 모두 읽은 상태로 시작(표시 없음)');
// PM 이 스레드를 만든다
await login('u_me'); await enter();
await say('/스레드 QA 일정 논의');
let b = await bar();
ok(b.at(-1).includes('QA 일정 논의') && await ev(`document.querySelector('.th-bub.on')?.innerText.includes('QA 일정')`), '만든 사람: 새 스레드로 이동 + 상단 버블(전체 · QA 일정 논의): ' + b.join(' | '));
await say('DB 이중화 방식 정해요');
await say('캐시 서버도 같이 봐요');
await shot('th-bar-me', 1400);
// 구매 담당: 메뉴와 상단 버블에 새 스레드 + 새 글 수
await login('u_fm'); await enter();
b = await bar();
ok(b.some(x => x.includes('QA 일정 논의')), '대상자: 대화방 상단 버블에 새 스레드: ' + b.join(' | '));
const badge = await ev(`[...document.querySelectorAll('.th-bub')].find(x=>x.innerText.includes('QA 일정'))?.querySelector('.th-n')?.innerText`);
ok(String(badge).startsWith('새'), '안 들어가 본 스레드는 [새] 표시: ' + badge);
const menu = await ev(`[...document.querySelectorAll('.m-left [data-act="pjt-th"]')].map(x=>x.innerText.replace(/\s+/g,' ').trim())`);
ok(menu.some(x => x.includes('QA 일정 논의') && x.includes('새')), '좌측 메뉴에도 스레드 + [새]: ' + menu.join(' | '));
await shot('th-bar-fm', 1400); await shot('th-bar-fm', 390);
await click('.th-bub[data-id]:not(.on):last-of-type');
let t = await text();
ok(t.includes('DB 이중화 방식 정해요') && await ev(`document.querySelector('.th-bub.on')?.innerText.includes('QA 일정')`), '버블 누르면 바로 그 스레드로');
await click('.th-bub[data-id="main"]');
ok(!(await ev(`[...document.querySelectorAll('.th-bub')].find(x=>x.innerText.includes('QA 일정'))?.querySelector('.th-n')`)), '들어갔다 나오면 표시 사라짐');
// PM 이 글을 더 쓰면 숫자로
await login('u_me'); await enter();
await click('.th-bub[data-id]:not(.on):last-of-type');
await say('결정은 금요일까지');
await login('u_fm'); await enter();
const n2 = await ev(`[...document.querySelectorAll('.th-bub')].find(x=>x.innerText.includes('QA 일정'))?.querySelector('.th-n')?.innerText`);
ok(n2 === '1', '들어가 본 뒤 새 글은 숫자로: ' + n2);
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
