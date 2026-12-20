// my AI 비동기 처리 점검(실제 Edge): 느린 AI 답(가짜 OpenAI 호환 서버, 5초)이 오는 동안에도
// 입력창에 쓰고·다른 명령을 보내고·메뉴를 열고·다른 탭으로 갔다 올 수 있는지, 답은 끝까지 오는지, 한글 조합 입력이 깨지지 않는지.
// 사용: 개발 서버(DEV_MODE=1, 새 데이터, Claude 키 비움)를 띄운 뒤 node frontend/tests/e2e_async.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8010/';
const LLM_PORT = 9460, SLOW_MS = 5000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const llm = createServer((req, res) => {
  let raw = ''; req.on('data', c => { raw += c; });
  req.on('end', async () => {
    const b = JSON.parse(raw || '{}');
    const sys = b.messages?.[0]?.content || '';
    if (!b.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: sys.includes('질문 분류기') ? 'OTHER' : 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } }));
    }
    await sleep(SLOW_MS);                                   // 느린 답
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const part of ['느린 답이 ', '도착했습니다.']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); res.end();
  });
}).listen(LLM_PORT);

const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9348', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9348/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const click = async (sel, wait = 400) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
const chat = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
const typeInp = async t => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'}}).then(r=>r.json())`);

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1800);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1800);
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  const c = await api('POST', '/admin/ai/connections', { preset: 'custom', name: '느린 LLM', model: 'slow-1', base_url: `http://localhost:${LLM_PORT}/v1`, api_key: '', company_data: true });
  ok(!!c.id, 'AI 연결(느린 가짜 LLM) 준비');
  await click('[data-act="page"][data-id="set"]', 800); await click('[data-act="page"][data-id="my"]', 1500);

  // 1) 느린 질문을 보내고 곧바로(답이 오기 전) 다른 일을 한다
  await typeInp('천천히 답해 주세요'); await click('[data-act="chat-send"]', 600);
  const t0 = Date.now();
  ok((await chat()).includes('천천히 답해 주세요') && (await ev(`document.getElementById('inp').value`)) === '', '보내자마자 화면이 돌아옴(내 말풍선 표시·입력창 비움)');
  ok(await ev(`!document.getElementById('inp').disabled`), '답을 기다리는 동안 입력창 사용 가능');
  await typeInp('/도움말'); await click('[data-act="chat-send"]', 900);
  ok((await chat()).includes('명령어') && !(await chat()).includes('느린 답이 도착'), '답을 기다리는 동안 다른 명령(/도움말)을 보내면 바로 처리됨');
  await click('[data-act="chat-chip"][data-menu="punch"]', 400);
  ok(await ev(`document.querySelector('[data-act="chat-chip"][data-menu="punch"]').getAttribute('aria-expanded')==='true'`), '답을 기다리는 동안 [출퇴근] 메뉴도 열림');
  await click('[data-act="chat-chip"][data-menu="punch"]', 300);
  await click('[data-act="page"][data-id="att"]', 700);
  ok((await ev(`sessionStorage.getItem('wh_page')`)) === 'att' && !(await ev(`!!document.getElementById('m-chat')`)), '답을 기다리는 동안 다른 탭(근태)으로 이동 가능');
  await click('[data-act="page"][data-id="my"]', 700);

  // 2) 한글 조합 중 화면 갱신이 와도 입력이 깨지지 않는다
  await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value='';})()`);
  await send('Input.imeSetComposition', { text: '안', selectionStart: 1, selectionEnd: 1 });
  ok(Date.now() - t0 < SLOW_MS, `여기까지 답이 오기 전에 진행(${Date.now() - t0}ms < ${SLOW_MS}ms)`);
  const done = await (async () => { for (let i = 0; i < 40; i++) { if ((await chat()).includes('느린 답이 도착했습니다')) return true; await sleep(300); } return false; })();
  await send('Input.insertText', { text: '안녕' });
  await sleep(500);
  ok(done, '느린 답도 끝까지 도착(뒤에서 진행)');
  ok((await ev(`document.getElementById('inp').value`)) === '안녕' && (await ev(`document.activeElement.id`)) === 'inp', '답이 도착해 화면이 갱신돼도 한글 조합 입력 유지(안녕)');
  const order = await chat();
  ok(order.indexOf('명령어') < order.indexOf('느린 답이 도착'), '나중에 보낸 /도움말 결과가 먼저, 느린 답은 도착한 순서대로');
  ok(!(await ev(`document.body.classList.contains('busy')`)), '처리가 모두 끝나면 진행 막대 꺼짐');
  ok(!errors.length, '스크립트 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
} catch (e) { ok(false, '중단: ' + e.message); }
finally { proc.kill(); llm.close(); console.log(`\n${n}개 점검`); process.exit(); }
