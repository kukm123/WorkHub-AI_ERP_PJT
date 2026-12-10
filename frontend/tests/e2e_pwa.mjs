// PWA 설치·업데이트 점검(실제 Edge): 설정 > 내 계정의 [PWA 모바일 설치 및 업데이트], 설치 앱의 새 버전 강제 업데이트.
// 사용: 개발 서버(DEV_MODE=1, 데모 데이터)를 띄운 뒤 node frontend/tests/e2e_pwa.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9344', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9344/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const setv = async (sel, v, evn = 'input') => { await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.focus(); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(evn)},{bubbles:true}));})()`); await sleep(350); };
const toastT = () => ev(`document.getElementById('toast').textContent`);
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
await send('Runtime.enable'); await send('Page.enable');
// 새로 고침 횟수를 세는 스크립트(강제 업데이트 = 한 번 더 로드)
await send('Page.addScriptToEvaluateOnNewDocument', { source: "sessionStorage.setItem('loads', String(+(sessionStorage.getItem('loads')||0)+1))" });
const loads = async () => +(await ev(`sessionStorage.getItem('loads')`));
const open = async () => { await send('Page.navigate', { url: URL_ }); await sleep(2500); };
const pane = () => ev(`document.querySelector('[aria-labelledby="pwa-h"]')?.innerText || ''`);
const toSettings = async () => { await click('[data-act="page"][data-id="set"]'); await click('[data-act="set-sub"][data-id="account"]'); };
const server = (await (await fetch(URL_ + 'auth/config')).json()).app_version;

await open(); await ev('localStorage.clear()'); await open();
await click('[data-act="login"][data-uid="u_owner"]'); await sleep(800);
await toSettings();
let t = await pane();
ok(t.includes('PWA 모바일 설치 및 업데이트') && t.includes('미설치') && await ev(`!!document.querySelector('[data-act="pwa-install"]')`), '브라우저: 미설치 표시 + [앱 설치]');
ok(t.includes(server) && (await ev(`localStorage.getItem('wh_app_ver')`)) === server, '서버 버전 표시·이 기기 버전 기록 ' + server);
await click('[data-act="pwa-install"]');
ok((await toastT()).includes('홈 화면에 추가'), '설치 창을 못 띄우는 환경 → 설치 방법 안내');

// 설치 앱(standalone) + 예전 버전 → 시작하자마자 강제 업데이트(캐시 삭제·새로 고침)
await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator,'standalone',{get:()=>true})" });
await ev(`localStorage.setItem('wh_app_ver','old000000000'); caches.open('workhub-old').then(c=>c.put('/x', new Response('x')))`);
const before = await loads();
await open(); await sleep(2500);
ok((await loads()) - before === 2, '설치 앱이 예전 버전 → 자동 새로 고침 1회(강제 업데이트)');
ok((await ev(`localStorage.getItem('wh_app_ver')`)) === server && !(await ev(`caches.keys().then(k=>k.includes('workhub-old'))`)), '새 버전 기록 + 예전 캐시 삭제');
const b2 = await loads(); await open();
ok((await loads()) - b2 === 1, '같은 버전이면 다시 새로 고침하지 않음');
await toSettings();
t = await pane();
ok(t.includes('설치한 앱으로 실행 중') && await ev(`!!document.querySelector('[data-act="pwa-update"]')`), '설치 앱: [지금 업데이트] 버튼');
const b3 = await loads();
await click('[data-act="pwa-update"]'); await sleep(2500);
ok((await loads()) - b3 === 1, '[지금 업데이트] → 캐시 비우고 새로 고침');
ok(errors.length === 0, '콘솔 예외 없음 ' + JSON.stringify(errors));
console.log(`${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
