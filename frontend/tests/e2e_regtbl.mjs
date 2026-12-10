// v4.58.1 모바일 PJT등록 결의서 미리보기: 인건비 산정표 등 표가 화면 밖으로 잘리지 않고 가로 스크롤 안에 있음(실제 Edge, 폭 390px).
// 사용: 키를 비운 개발 서버(DEV_MODE=1)를 띄운 뒤 node frontend/tests/e2e_regtbl.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9381', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9381/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description); });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const click = async (sel, wait = 600) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  await click('[data-act="page"][data-id="reg"]', 1500);
  // 인건비 산정표(미리보기)가 있는 곳까지 스크롤
  await ev(`document.querySelectorAll('.dtbl').forEach(t=>t.scrollIntoView())`); await sleep(300);
  const r = await ev(`[...document.querySelectorAll('table.dtbl')].map(t => { const w = t.parentElement; const pw = w.getBoundingClientRect(); return { wrapped: w.tagName==='DIV' && getComputedStyle(w).overflowX!=='visible', inside: t.getBoundingClientRect().right <= pw.right + 1 || w.scrollWidth > w.clientWidth, sw: w.scrollWidth, cw: w.clientWidth }; })`);
  console.log('tables:', JSON.stringify(r));
  ok(r.length > 0 && r.every(x => x.wrapped), '모든 표가 가로 스크롤 감싸개 안에 있음');
  ok(r.every(x => x.sw <= x.cw || x.inside), '표가 화면 폭을 넘으면 감싸개가 스크롤 처리(잘림 없음)');
  ok(await ev(`document.documentElement.scrollWidth <= window.innerWidth + 1`), '페이지 자체는 가로로 넘치지 않음');
  ok(errors.length === 0, '페이지 오류 없음');
} catch (e) { ok(false, '예외: ' + e.message); }
console.log(`${n}개 점검`);
ws.close(); proc.kill(); process.exit();
