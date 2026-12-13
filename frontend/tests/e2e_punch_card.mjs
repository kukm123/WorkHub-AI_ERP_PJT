// 출근 질문 말풍선 = 결과 말풍선(v4.87) 점검(실제 Edge): (예) 를 누르면 같은 말풍선 안에서 결과 문장으로 바뀐다(말풍선이 둘로 나뉘지 않음).
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터)를 띄운 뒤 node frontend/tests/e2e_punch_card.mjs http://localhost:8000/
// 참고: PC 에서는 시간만 기록하므로 지도는 확인하지 않는다(지도는 휴대폰 GPS 기록에서만 생김).
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9363', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9363/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const typeInp = async t => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); };
const sendText = async (t, wait = 1500) => { await typeInp(t); await click('[data-act="chat-send"]', wait); };
const last = sel => ev(`(()=>{const a=[...document.querySelectorAll(${JSON.stringify(sel)})]; const e=a.pop(); if(!e) return false; e.click(); return true;})()`).then(async r => { if (!r) throw new Error('없음: ' + sel); await sleep(1500); });
const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'}}).then(r=>r.json())`);
const clock = async t => { await api('POST', '/dev/clock', { now: t }); await send('Page.reload'); await sleep(2500); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
// 질문 문장을 담은 말풍선(.mrow) 들
const askRows = () => ev(`[...document.querySelectorAll('#m-chat .mrow')].filter(r => r.innerText.includes('시간을 기록하시겠습니까')).map(r => r.innerText)`);

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  await clock('2026-12-05T10:15:00');

  await sendText('/출근'); await sleep(1000);
  let rows = await askRows();
  ok(rows.length === 1, '질문 카드가 말풍선 하나로 떠 있음');
  await last('[data-act="chat-ask"][data-do="yes"]');
  rows = await askRows();
  ok(rows.length === 1, '(예) 뒤에도 질문 말풍선은 하나');
  ok(rows.length === 1 && rows[0].includes('출근하셨습니다'), '같은 말풍선 안에 기록 결과 문장');
  ok(!(await ev(`document.getElementById('m-chat')?.innerText.includes('기록 중')`)), '"기록 중…" 임시 말풍선이 남지 않음');
  ok(!(await ev(`!!document.querySelector('#m-chat [data-act="chat-ask"][data-do="yes"]:not([disabled])')`)), '예·아니오 버튼은 사라지고 "예" 표시만 남음');
  await sleep(300);
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
