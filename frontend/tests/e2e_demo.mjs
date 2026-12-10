// v4.57 사용 예시 시연 모달(실제 Edge): 예시는 내 대화창이 아니라 모달 안 대화로 연출 · 입력칸 타이핑 → 전송 → AI 생각 중 → 답·카드 · 닫기·다시 보기 · 모바일 전체 화면.
// 사용: 키를 비운 개발 서버(DEV_MODE=1)를 띄운 뒤 node frontend/tests/e2e_demo.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9373', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9373/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

const log = () => ev(`document.getElementById('demo-log')?.innerText || ''`);
const until = async (fn, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(150); } return false; };
const openEx = async id => { await click('[data-act="chat-chip"][data-menu="examples"]', 300); await click(`[data-act="chat-chip"][data-example="${id}"]`, 300); };
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_me"]', 2000);
  const before = await chat();
  await openEx('in');
  ok(await ev(`!!document.querySelector('.demo-view[role="dialog"]')`), '[사용 예시 › 출근] → 시연 모달');
  ok(await until(async () => (await ev(`document.querySelector('.demo-inp')?.innerText || ''`)).startsWith('출')), '입력칸에 글자가 써짐(타이핑 연출)');
  ok(await until(async () => (await log()).includes('출근할게요')), '전송 → 내 말풍선');
  ok(await until(async () => (await log()).includes('생각 중')), 'AI "생각 중" 표시');
  ok(await until(async () => (await log()).includes('출근하셨습니다')), 'AI 답 + 기록 카드');
  ok(await until(() => ev(`!!document.querySelector('[data-act="demo-replay"]')`)), '끝나면 [다시 보기]·[닫기]');
  ok((await chat()) === before, '내 대화창에는 아무것도 추가되지 않음');
  const box = await ev(`(()=>{const r=document.querySelector('.demo-view').getBoundingClientRect(); return [r.width, r.height];})()`);
  ok(box[0] <= 530 && box[1] > 500, '데스크톱: 가운데 휴대폰 크기 창 ' + JSON.stringify(box));
  await click('[data-act="demo-replay"]', 600);
  ok(!(await log()).includes('출근하셨습니다'), '다시 보기 → 처음부터');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(500);
  ok(!(await ev(`!!document.querySelector('.demo-view')`)), 'Esc → 닫힘(재생 중단)');
  await sleep(2500);
  ok(!(await ev(`!!document.querySelector('.demo-view')`)) && (await chat()) === before, '닫은 뒤 다시 뜨거나 대화창에 남지 않음');
  // 확정 양식: 모달 안에서 눌러 볼 수 있음
  await openEx('ot');
  ok(await until(() => ev(`!!document.querySelector('.demo-view [data-act="slip-act"][data-do="ok"]')`)), '연장근무: 모달 안 확정 양식');
  await click('.demo-view [data-act="slip-act"][data-do="cancel"]', 400);
  ok(await until(async () => (await log()).includes('취소했습니다')), '양식 [취소] → 모달 안 AI 답');
  await click('.demo-view .sheet-head [data-act="demo-close"]', 400);
  // 모바일: 전체 화면
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(500);
  await openEx('annual');
  const mb = await ev(`(()=>{const r=document.querySelector('.demo-view').getBoundingClientRect(); return [r.left, r.top, r.width, r.height];})()`);
  ok(mb[0] === 0 && mb[1] === 0 && mb[2] === 390 && mb[3] >= 840, '모바일: 전체 화면 모달 ' + JSON.stringify(mb));
  ok(await until(() => ev(`!!document.querySelector('.demo-view [data-act="slip-act"]')`)), '모바일: 휴가 양식까지 재생');
  ok(await ev(`(()=>{const l=document.getElementById('demo-log'); return l.scrollWidth <= l.clientWidth + 1;})()`), '모바일: 가로 넘침 없음');
  await send('Page.captureScreenshot', { format: 'png' }).then(r => import('node:fs').then(fs => fs.writeFileSync(join(tmpdir(), 'demo-mobile.png'), Buffer.from(r.result.data, 'base64'))));
  await click('.demo-view .sheet-head [data-act="demo-close"]', 400);
  ok(errors.length === 0, '페이지 오류 없음 ' + (errors.length ? JSON.stringify(errors) : ''));
} catch (e) { ok(false, '예외: ' + e.message); }
console.log(`${n}개 점검`);
ws.close(); proc.kill();
process.exit();
