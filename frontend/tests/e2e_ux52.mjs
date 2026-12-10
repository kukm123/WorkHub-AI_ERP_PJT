// v4.52 사용성 점검(실제 Edge): 새로 접속 = my AI 첫 화면(새로 고침은 유지) · 느린 로딩 중에도 탭 이동 반응 · 입력창 자동 확대 · 터치 기기 Enter = 줄바꿈.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터)를 띄운 뒤 node frontend/tests/e2e_ux52.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9371', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9371/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_owner"]', 2000);

  // 1) 새로 고침은 보던 화면 유지, 새로 접속(새 탭·세션)은 항상 my AI
  await click('[data-act="page"][data-id="att"]', 1500);
  await send('Page.reload'); await sleep(2500);
  ok(await ev(`!!document.getElementById('inp')`) === false, '같은 탭 새로 고침: 보던 화면(근태) 유지');
  await ev('sessionStorage.clear()'); await send('Page.reload'); await sleep(2500);
  ok(await ev(`!!document.getElementById('inp')`), '새로 접속(세션 없음): my AI 가 첫 화면');

  // 2) 탭 이동: 다른 처리 중이어도 바로 반응 · 마지막 이동만 그린다 · 0.7초 넘는 요청은 '불러오는 중' 스피너
  await ev(`(()=>{const f=window.fetch; window.__slow=true; window.__calls=[]; window.fetch=(u,o)=>{window.__calls.push(String(u)); return window.__slow&&String(u).includes('/attendance/week')?new Promise(r=>setTimeout(()=>r(f(u,o)),1500)):f(u,o);};})()`);
  await ev(`document.querySelector('#nav [data-act="page"][data-id="att"]').click()`); await sleep(250);
  ok(await ev(`!!document.querySelector('#nav [data-id="att"].on')`) && await ev(`!!document.querySelector('#page .spin')`), '탭을 누르면 바로 선택 표시 · 0.15초 넘으면 스피너');
  await sleep(700);
  ok(await ev(`!!document.querySelector('#slow.on')`), '0.7초 넘는 요청 → 화면 위 "불러오는 중" 스피너(콜드 스타트 대비)');
  await ev(`document.querySelector('#nav [data-act="page"][data-id="my"]').click()`); await sleep(150);
  ok(await ev(`!!document.getElementById('inp')`), '느린 로딩 중에도 다른 탭 클릭이 먹힘(기억해 둔 my AI 바로 표시)');
  await sleep(2000);
  ok(await ev(`!!document.getElementById('inp')`) && !(await ev(`!!document.querySelector('#slow.on')`)), '늦게 온 응답이 화면을 덮지 않음 · 끝나면 스피너 사라짐');
  await ev(`window.__slow=false; window.__calls=[]`);
  // 3) 탭 캐시: 한 번 본 화면은 바로 그리고(요청 없이), 오래되면 뒤에서 새로 받음
  await ev(`document.querySelector('#nav [data-act="page"][data-id="att"]').click()`); await sleep(60);
  ok(await ev(`!document.getElementById('inp') && !document.querySelector('#page .spin') && document.getElementById('page').innerText.length > 50`), '다시 연 근태 탭은 기억해 둔 자료로 즉시 표시(스피너 없음)');
  { const cs = await ev(`window.__calls.filter(u=>u.includes('/attendance/'))`); ok(cs.length === 0, '20초 안에 다시 열면 서버 요청 없음 ' + JSON.stringify(cs)); }
  await ev(`document.querySelector('#nav [data-act="page"][data-id="my"]').click()`); await sleep(300);
  await ev(`(()=>{const n=Date.now; Date.now=()=>n()+60000;})()`);
  await ev(`document.querySelector('#nav [data-act="page"][data-id="att"]').click()`); await sleep(60);
  const instant = await ev(`!document.querySelector('#page .spin') && !document.getElementById('inp')`);
  await sleep(1500);
  ok(instant && (await ev(`window.__calls.filter(u=>u.includes('/attendance/week')).length`)) >= 1, '오래된 화면은 즉시 표시 후 뒤에서 새로 받음(stale-while-revalidate)');
  await ev(`document.querySelector('#nav [data-act="page"][data-id="my"]').click()`); await sleep(800);

  // 4) 입력창: 글이 많아지면 늘어남(화면 40%까지)
  const h1 = await ev(`document.getElementById('inp').offsetHeight`);
  await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=Array(12).fill('긴 줄 입력 테스트').join(String.fromCharCode(10)); e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(300);
  const h2 = await ev(`document.getElementById('inp').offsetHeight`);
  ok(h2 > h1 * 2.5 && h2 <= 900 * 0.4 + 4, `입력창 자동 확대 (${h1}px → ${h2}px, 최대 40%)`);

  // 5) 키패드(터치 전용 기기): Enter = 줄바꿈, 보내지 않음 / PC: Enter = 보내기
  const before = await ev(`document.querySelectorAll('#m-chat .msg').length`);
  await ev(`(()=>{const e=document.getElementById('inp'); e.value='한 줄'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await ev(`(()=>{window.matchMedia=q=>({matches: q.includes('coarse'), addEventListener(){}, removeEventListener(){}}); const e=document.getElementById('inp'); const k=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}); e.dispatchEvent(k); window.__prevented=k.defaultPrevented;})()`); await sleep(800);
  ok(await ev(`window.__prevented`) === false && await ev(`document.getElementById('inp').value`) === '한 줄', '터치 기기: Enter 는 보내지 않음(기본 동작 = 줄바꿈)');
  ok(await ev(`document.getElementById('inp').getAttribute('enterkeyhint')`) === 'enter', '키패드 Enter 키 표시는 "줄바꿈"(enterkeyhint=enter)');
  await click('[data-act="chat-send"]', 2500);
  ok((await ev(`document.getElementById('m-chat').innerText`)).includes('한 줄'), '[전송] 버튼으로만 보냄');
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) {
  ok(false, '예외: ' + e.message);
} finally {
  console.log(`${n}개 점검`);
  ws.close(); proc.kill();
  process.exit();
}
