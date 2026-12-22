// my AI 답 말풍선의 [실행] 버튼 점검(실제 Edge): AI 가 제안 도구 없이 글로만 명령을 안내해도(예: "/외근 명령을 …")
// 그 말풍선에 [외근 실행] 버튼이 붙고, 누르거나 "실행"이라고만 답해도 같은 말을 다시 하지 않고 실행된다.
// 명령을 셋 이상 나열한 안내에는 버튼을 붙이지 않는다. 가짜 OpenAI 호환 LLM(포트 9461)을 사내 연결로 쓴다.
// 사용: 개발 서버(DEV_MODE=1, 새 데이터, Claude 키 비움, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//       node frontend/tests/e2e_quick_run.mjs http://localhost:8000/
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const LLM_PORT = 9461;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const REPLY = {
  외근: '외근을 남기시려는 건가요? 지금 위치에서 기록하려면 /외근 명령을 실행해 주세요.',
  목록: '근태 명령은 /출근 /퇴근 /외근 /직출근 이 있습니다.',
  실행: '지금은 실행할 항목이 없습니다. 무엇을 도와드릴까요?',
};
let streamCalls = 0;
const lastUser = b => [...(b.messages || [])].reverse().find(m => m.role === 'user')?.content || '';
const llm = createServer((req, res) => {
  let raw = ''; req.on('data', c => { raw += c; });
  req.on('end', () => {
    const b = JSON.parse(raw || '{}');
    const sys = b.messages?.[0]?.content || '';
    if (!b.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: sys.includes('질문 분류기') ? 'OTHER' : 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } }));
    }
    streamCalls++;
    const u = String(lastUser(b));
    const text = u.includes('목록') ? REPLY.목록 : u.trim() === '실행' ? REPLY.실행 : REPLY.외근;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); res.end();
  });
}).listen(LLM_PORT);

const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9352', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9352/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const say = async (t, wait = 1500) => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); await click('[data-act="chat-send"]', wait); };
const until = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (await fn()) return true; await sleep(250); } return false; };
const quickBtns = () => ev(`[...document.querySelectorAll('[data-act="chat-quick"]')].map(b=>b.textContent.trim())`);
const askCards = () => ev(`[...document.querySelectorAll('.card-k')].filter(k=>k.textContent.includes('GPS 근태 · 외근')).length`);
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'}}).then(r=>r.json())`);

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ + '?sim=1' }); await sleep(1500);   // 시연 위치(개발 모드): PC 에서도 GPS 흐름
  await click('[data-act="login"][data-uid="u_owner"]', 2000);
  const c = await api('POST', '/admin/ai/connections', { preset: 'custom', name: '가짜 LLM', model: 'fake-1', base_url: `http://localhost:${LLM_PORT}/v1`, api_key: '', company_data: true });
  ok(!!c.id, 'AI 연결(가짜 LLM) 준비');
  await click('[data-act="page"][data-id="set"]', 800); await click('[data-act="page"][data-id="my"]', 1500);

  // 1) 글로만 안내한 명령 → 말풍선에 [외근 실행]
  await say('외근');
  ok(await until(async () => (await chat()).includes('/외근 명령을 실행해 주세요')), 'AI 가 명령을 글로만 안내(제안 도구 없음)');
  ok(JSON.stringify(await quickBtns()) === JSON.stringify(['외근 실행']), '그 말풍선에 [외근 실행] 버튼');

  // 2) 버튼 → 바로 외근 위치 확인(같은 말을 다시 하지 않음), 버튼은 '실행함'
  const calls0 = streamCalls;
  await click('[data-act="chat-quick"][data-cmd="/외근"]', 1500);
  ok(await until(async () => (await askCards()) === 1), '[외근 실행] → 외근 위치 확인 카드(예/아니오)');
  ok((await quickBtns()).length === 0 && (await chat()).includes('실행함 · /외근'), '버튼은 한 번만: [실행함 · /외근]으로 바뀜');
  ok(streamCalls === calls0, '버튼 실행은 AI 를 다시 부르지 않음');
  await click('[data-act="chat-ask"][data-do="no"]', 800);

  // 3) "실행"이라고만 답해도 직전 답의 명령을 실행
  await say('외근 남길래');
  ok(await until(async () => (await quickBtns()).length === 1), '다시 글로 안내 → [외근 실행] 버튼');
  const calls1 = streamCalls;
  await say('실행', 1500);
  ok(await until(async () => (await askCards()) === 2), '"실행" 입력 → 직전 답의 /외근 실행(외근 위치 확인 카드)');
  ok(streamCalls === calls1, '"실행"은 AI 로 보내지 않음');
  ok((await quickBtns()).length === 0, '"실행"으로 쓴 버튼도 실행함으로 바뀜');
  await click('[data-act="chat-ask"][data-do="no"]', 800);

  // 4) 실행할 것이 없을 때 "실행"은 평소처럼 AI 로
  const calls2 = streamCalls;
  await say('실행');
  ok(await until(async () => streamCalls === calls2 + 1), '실행할 버튼이 없으면 "실행"은 AI 에게 보냄');

  // 5) 명령을 셋 이상 나열한 안내에는 버튼을 붙이지 않음
  await say('명령 목록 알려줘');
  ok(await until(async () => (await chat()).includes('근태 명령은 /출근')), '명령 목록 안내 답');
  ok((await quickBtns()).length === 0, '명령 나열(셋 이상)에는 [실행] 버튼 없음');

  // 6) 새로 고침해도 버튼 상태 유지
  await say('외근');
  await until(async () => (await quickBtns()).length === 1);
  await send('Page.navigate', { url: URL_ + '?sim=1' }); await sleep(2000);
  ok(JSON.stringify(await quickBtns()) === JSON.stringify(['외근 실행']) && (await chat()).includes('실행함 · /외근'), '새로 고침 후에도 버튼·실행함 표시 유지');

  ok(errors.length === 0, '브라우저 콘솔 예외 없음 ' + errors.join(' | '));
} catch (e) {
  ok(false, '예외: ' + e.message);
} finally {
  console.log(`\n${n}개 점검`);
  ws.close(); proc.kill(); llm.close();
  process.exit();
}
