// v4.59 결재선 위치: PJT등록의 결재자·참조(통보)를 입력 폼이 아니라 예산 결의서 결재 칸 아래에서 바로 추가(실제 Edge, 데스크톱·모바일).
// 사용: 키를 비운 개발 서버(DEV_MODE=1)를 띄운 뒤 node frontend/tests/e2e_regline.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9383', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9383/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
  for (const [w, h, mob] of [[1366, 900, false], [390, 844, true]]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: mob });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_me"]', 2000);
  await click('[data-act="page"][data-id="reg"]', 1500);
  const tag = mob ? '[모바일] ' : '[데스크톱] ';
  ok(!(await ev(`document.body.innerText.includes('5. 결재선')`)), tag + '입력 폼에서 결재선 구간이 사라짐');
  ok(await ev(`!!document.querySelector('#reg-prev .ln-edit [data-act="op-toggle"][data-key="ln-appr"]')`), tag + '결재선 편집이 예산 결의서 결재 칸 아래에 있음');
  ok(await ev(`!!document.querySelector('#reg-prev .ln-edit [data-act="op-toggle"][data-key="ln-noti"]') && document.querySelector('[data-act="op-toggle"][data-key="ln-noti"]').textContent.includes('참조(통보)')`), tag + '참조(통보) 추가 버튼');
  await click('#reg-prev [data-act="op-toggle"][data-key="ln-appr"]', 500);
  await ev(`(()=>{const e=document.getElementById('op-q-ln-appr'); if(e){ e.value='한대표'; e.dispatchEvent(new Event('input',{bubbles:true})); }})()`); await sleep(500);
  await click('#reg-prev [data-act="op-pick"][data-key="ln-appr"][data-id="u_owner"]', 600);
  await click('#reg-prev [data-act="op-toggle"][data-key="ln-appr"]', 500);
  ok(await ev(`document.getElementById('reg-prev').innerText.includes('결재 1') && document.getElementById('reg-prev').innerText.includes('한대표')`), tag + '결재자 추가 → 결의서 결재 칸에 반영');
  await click('#reg-prev [data-act="op-toggle"][data-key="ln-noti"]', 500);
  await click('#reg-prev [data-act="op-pick"][data-key="ln-noti"][data-id="u_fm"]', 600);
  await click('#reg-prev [data-act="op-toggle"][data-key="ln-noti"]', 500);
  ok(await ev(`document.getElementById('reg-prev').innerText.includes('통보')`), tag + '참조(통보) 추가 → 반영');
  ok(await ev(`[...document.querySelectorAll('#reg-prev .ln-edit table, #reg-prev .ln-edit .dtbl')].length === 0`), tag + '편집기 안에 표 없음(레이아웃)');
  const box = await ev(`(()=>{const r=document.querySelector('#reg-prev .ln-edit').getBoundingClientRect(); return [Math.round(r.width), Math.round(window.innerWidth)];})()`);
  ok(box[0] <= box[1], tag + '편집기가 화면 폭 안에 있음 ' + JSON.stringify(box));
  }
  ok(errors.length === 0, '페이지 오류 없음');
} catch (e) { ok(false, '예외: ' + e.message); }
console.log(`${n}개 점검`);
ws.close(); proc.kill(); process.exit();
