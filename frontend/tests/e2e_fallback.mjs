// v4.60 my AI 기본 응답(AI 없이) 점검(실제 Edge): '출근했어' 는 오늘 기록을 먼저 보고, 이유 안내 줄이 나온다. 위치 후속 질문은 정정 안내.
// 사용: 키를 비운 개발 서버(DEV_MODE=1)를 띄운 뒤 node frontend/tests/e2e_fallback.mjs http://localhost:8000/
// 사용: 키를 비운 개발 서버(DEV_MODE=1)를 띄운 뒤 node frontend/tests/e2e_myfile.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9385', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9385/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push((x.exception?.description || x.text) + ' @' + (x.url || x.scriptId) + ':' + x.lineNumber); }
  if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const click = async (sel, wait = 500) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
const chat = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const pageIs = () => ev(`document.querySelector('#nav [data-act="page"].on, #nav [aria-current="page"]')?.dataset.id || ''`);
  await send('Runtime.enable'); await send('Page.enable');

const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(150); } return false; };
const dropAt = (x, y, name) => ev(`(async()=>{
  const dt=new DataTransfer(); dt.items.add(new File(['드롭 테스트 본문 '.repeat(20)], ${JSON.stringify(name)}, {type:'text/plain'}));
  const at=()=>document.elementFromPoint(${x},${y});
  for (const type of ['dragenter','dragover','dragover']) { at().dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientX:${x},clientY:${y}})); await new Promise(r=>setTimeout(r,50)); }
  const t=at(); const prevented=!t.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,clientX:${x},clientY:${y}}));
  await new Promise(r=>setTimeout(r,700));
  return prevented;
})()`);
const closeUp = async () => { if (await ev(`!!document.getElementById('fd-title')`)) { await ev(`document.querySelector('[data-act="fd-cancel"]').click()`); await sleep(400); } };
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_me"]', 2000);
  const say = async v => { await ev(`(()=>{const e=document.getElementById('inp'); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(200); await ev(`document.querySelector('[data-act="chat-send"]').click()`); await sleep(1500); };
  await say('출근했어');
  const t1 = await chat();
  ok(t1.includes('AI 연결이 없어 기본 응답') || t1.includes('기본 응답(규칙 기반)'), '기본 응답 이유 안내 줄이 보임');
  ok(t1.includes('기록이 아직 없어요') || t1.includes('이미 출근 기록이 있어요'), '과거형 "출근했어" → 오늘 기록을 먼저 확인해 답');
  await say('최근 내 위치 등록');
  const t2 = await chat();
  ok(/에 \d\d:\d\d .{2,3}으로 등록되어 있습니다/.test(t2) || t2.includes('아직 기록이 없어요'), '위치 조회(v4.61) → 장소·시각으로 답하거나 기록 없음 안내');
  ok(!/\d{2}\.\d{4,}/.test(t2), '좌표 숫자가 보이지 않음');
  await say('위치가 틀렸어');
  const t3 = await chat();
  ok(t3.includes('위치는 바꿀 수 없습니다') || t3.includes('아직 기록이 없어요'), '위치 변경 요청 → 정정 안내(근태 기록 불변)');
  ok(errors.length === 0, '페이지 오류 없음 ' + (errors.length ? JSON.stringify(errors) : ''));
} catch (e) { ok(false, '예외: ' + e.message); }
console.log(`${n}개 점검`);
ws.close(); proc.kill();
process.exit();
