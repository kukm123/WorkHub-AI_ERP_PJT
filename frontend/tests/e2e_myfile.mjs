// v4.58 my AI 파일 올리기(실제 Edge): 📎 → 파일 선택 · 놓기(대화·헤더·정보 패널) · 화면 밖 놓기는 안내만.
// 사용: 키를 비운 개발 서버(DEV_MODE=1)를 띄운 뒤 node frontend/tests/e2e_myfile.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9375', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9375/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
  // 1) 📎 → 파일 선택: 파일 창을 연 뒤에도 입력칸이 그대로 있어야 선택 결과를 받는다
  await ev(`window.__clicked=null; document.addEventListener('click',e=>{ if(e.target.id==='fd-file') window.__clicked=e.target; }, true); HTMLInputElement.prototype.__c=HTMLInputElement.prototype.click; HTMLInputElement.prototype.click=function(){ if(this.id==='fd-file') window.__clicked=this; return this.__c.call(this); };`);
  await click('[data-act="fd-pick"]', 600);
  ok(await ev(`!!window.__clicked && window.__clicked.isConnected`), '📎 누른 뒤 파일 입력칸이 그대로 있음(화면이 다시 그려지지 않음)');
  await ev(`(()=>{const dt=new DataTransfer(); dt.items.add(new File(['회의 메모 본문 '.repeat(20)], 'memo.txt', {type:'text/plain'})); const el=window.__clicked; el.files=dt.files; el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  ok(await until(() => ev(`!!document.getElementById('fd-title')`)), '파일 선택 → 업로드 창(제목 입력칸)');
  await ev(`(()=>{const e=document.getElementById('fd-title'); e.value='회의 메모'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await click('[data-act="fd-up"]', 2500);
  ok(await until(async () => (await chat()).includes('회의 메모')), '업로드 → 대화에 문서 카드');
  // 2) 드래그앤드롭: 대화 · 헤더 · 오른쪽 정보 패널 모두 업로드 창
  const hp = await ev(`(()=>{const r=document.querySelector('.m-head').getBoundingClientRect(); return [Math.round(r.left+r.width/2), Math.round(r.top+r.height/2)];})()`);
  for (const [label, x, y] of [['대화', 600, 400], ['my AI 헤더', hp[0], hp[1]], ['정보 패널', 1300, 400]]) {
    const prevented = await dropAt(x, y, `drop-${x}.txt`);
    ok(prevented && await ev(`!!document.getElementById('fd-title')`), `드래그앤드롭(${label}) → 업로드 창`);
    await closeUp();
  }
  // 3) 화면 밖(왼쪽 목록 바깥 등): 브라우저가 파일을 열지 않고 안내
  ok(await dropAt(600, 6, 'top.txt') && await ev(`(document.getElementById('toast')?.innerText||'').includes('끌어다 놓아')`), '앱 최상단 바에 놓아도 안내(브라우저가 파일을 열지 않음)');
  ok(await dropAt(1360, 890, 'outside.txt') && await ev(`(document.getElementById('toast')?.innerText||'').includes('끌어다 놓아')`), '화면 밖에 놓으면 안내(브라우저가 파일을 열지 않음)');
  ok(errors.length === 0, '페이지 오류 없음 ' + (errors.length ? JSON.stringify(errors) : ''));
} catch (e) { ok(false, '예외: ' + e.message); }
console.log(`${n}개 점검`);
ws.close(); proc.kill();
process.exit();
