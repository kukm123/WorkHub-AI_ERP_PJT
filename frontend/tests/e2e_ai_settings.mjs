// AI 연결 설정 점검(실제 Edge): 설정 > 관리 > AI 연결에서 연결 추가(키 마스킹)·테스트·작업 배정(대체 순서)·사내 데이터 차단,
// 그리고 my AI 답이 배정한 연결로 오는지. 외부 서비스 대신 이 스크립트가 띄우는 가짜 OpenAI 호환 서버(사내 연결)를 쓴다.
// 사용: 개발 서버(DEV_MODE=1, 데모 데이터, ANTHROPIC_API_KEY 비움)를 띄운 뒤 node frontend/tests/e2e_ai_settings.mjs http://localhost:8010/
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8010/';
const LLM_PORT = 9450, DEAD_PORT = 9451;
const KEY = 'sk-local-SECRET5678';
const seen = [];
// 가짜 OpenAI 호환 LLM: 분류 질문엔 OTHER, 그 밖엔 스트리밍 답
const llm = createServer((req, res) => {
  let raw = ''; req.on('data', c => { raw += c; });
  req.on('end', () => {
    const b = JSON.parse(raw || '{}'); seen.push({ auth: req.headers.authorization, body: b });
    const sys = b.messages?.[0]?.content || '';
    const text = sys.includes('질문 분류기') ? 'OTHER' : sys.includes('single word OK') ? 'OK' : '사내 모델이 답합니다. 반갑습니다.';
    if (b.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const part of [text.slice(0, 5), text.slice(5)]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); res.end();
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
    }
  });
}).listen(LLM_PORT);

const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9345', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9345/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const click = async (sel, wait = 900) => { const ok = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!ok) throw new Error('없음: ' + sel); await sleep(wait); };
const clickIf = async (sel, wait = 700) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (r) await sleep(wait); return r; };
const setv = async (sel, v, evn = 'input') => { await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.focus(); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(evn)},{bubbles:true}));})()`); await sleep(500); };
const body = () => ev('document.body.innerText');
const toastT = () => ev(`document.getElementById('toast').textContent`);
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const open = async () => { await send('Page.navigate', { url: URL_ }); await sleep(2000); };
const login = async uid => { await ev('localStorage.clear()'); await open(); await click(`[data-act="login"][data-uid="${uid}"]`); };
const toAiTab = async () => { await click('[data-act="page"][data-id="set"]'); await click('[data-act="set-sub"][data-id="mcp"]'); await click('[data-act="conn-tab"][data-id="ai"]', 1200); };
const addConn = async (preset, f) => {
  await click('[data-act="ai-add"]');
  await setv('#ai-preset', preset, 'change');
  for (const [k, v] of Object.entries(f)) await setv(`[data-aif="${k}"]`, v);
  await click('[data-act="ai-save"]', 1200);
};

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
await open();

// 1) 권한: 전사 관리자에게는 AI 연결 탭이 없다(설정 > AI·MCP 연결)
await login('u_fm'); await click('[data-act="page"][data-id="set"]'); await click('[data-act="set-sub"][data-id="mcp"]');
ok(!(await ev(`!!document.querySelector('[data-act="conn-tab"][data-id="ai"]')`)) && (await body()).includes('MCP 연결'), '전사 관리자: AI·MCP 연결에 AI 연결 탭 없음(소유자 전용), MCP 연결만');

// 2) 소유자: 빈 목록 → 사내 연결 추가(키 마스킹)
await login('u_owner'); await toAiTab();
let t = await body();
ok(t.includes('AI 연결') && t.includes('등록된 AI 연결이 없습니다') && t.includes('작업별 배정'), '소유자: AI 연결 탭·빈 목록·작업별 배정');
ok(t.includes('쓸 수 있는 연결 없음'), '연결이 없으면 작업마다 "쓸 수 있는 연결 없음"');
await addConn('custom', { name: '사내 테스트 LLM', model: 'local-1', base_url: `http://localhost:${LLM_PORT}/v1`, api_key: KEY });
t = await body();
const html = await ev('document.body.innerHTML');
ok(t.includes('사내 테스트 LLM') && t.includes('••••5678') && !html.includes('SECRET'), '연결 추가: 키는 끝 4자리만 표시(화면 HTML 에 원문 없음)');
const api = await ev(`fetch('/admin/ai',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.text())`);
ok(!api.includes('SECRET') && !api.includes('key_enc'), 'API 응답에도 키 원문·암호문 없음');

// 3) 연결 테스트
await click('[data-act="ai-test"]', 1500);
ok((await toastT()).includes('연결 정상') && (await body()).includes('정상'), '[테스트] → 연결 정상(응답 시간 표시)');
ok(seen.some(s => s.auth === 'Bearer ' + KEY), '서버가 저장된 키로 호출(Bearer)');

// 4) 고장 연결 추가 → 대화 작업에 [고장 → 사내] 순서 배정(하이브리드 대체)
await addConn('custom', { name: '고장 연결', model: 'dead-1', base_url: `http://localhost:${DEAD_PORT}/v1`, api_key: '' });
const ids = await ev(`fetch('/admin/ai',{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json()).then(j=>j.connections.map(c=>[c.name,c.id]))`);
const idOf = name => ids.find(x => x[0] === name)[1];
await setv('[data-airt="chat"]', idOf('고장 연결'), 'change'); await sleep(800);
await setv('[data-airt="chat"]', idOf('사내 테스트 LLM'), 'change'); await sleep(800);
t = await ev(`[...document.querySelectorAll('tbody tr')].find(r=>r.innerText.includes('명령 해석·대화'))?.innerText || ''`);
ok(t.indexOf('고장 연결') >= 0 && t.indexOf('고장 연결') < t.indexOf('사내 테스트 LLM') && t.includes('자동으로'), '대화 작업: 1. 고장 연결 → 2. 사내 테스트 LLM 직접 배정');

// 5) 외부 연결(사내 데이터 허용 안 함)은 사내 데이터 작업에 고를 수 없다
await addConn('openai', { name: '외부 GPT', model: 'gpt-5-mini', api_key: 'sk-fake-0000' });
const dis = await ev(`(()=>{const o=document.querySelector('[data-airt="analysis"] option[value="${'X'}"]'); return [...document.querySelectorAll('[data-airt="analysis"] option')].filter(o=>o.textContent.includes('외부 GPT')).map(o=>[o.disabled,o.textContent])})()`);
ok(dis.length === 1 && dis[0][0] && dis[0][1].includes('사내 데이터 전송 허용 안 됨'), '사내 데이터 분석: 외부 GPT 선택 불가(사유 표시)');
const dis2 = await ev(`[...document.querySelectorAll('[data-airt="web"] option')].filter(o=>o.textContent.includes('외부 GPT')).map(o=>o.disabled)`);
ok(dis2.length === 1 && dis2[0] === false, '외부 검색 질문: 외부 GPT 선택 가능');
await click('[data-act="ai-add"]'); await setv('#ai-preset', 'openai', 'change');
const wf = await ev(`(()=>{const c=document.querySelector('[data-aic="web"]'); return [c.checked, c.disabled, document.getElementById('ai-model').value]})()`);
ok(wf[0] && !wf[1] && wf[2] === 'gpt-6-luna', 'OpenAI 추가 양식: 기본 모델 gpt-6-luna, 웹 검색 켜짐(선택 가능)');
await setv('#ai-preset', 'xai', 'change');
ok(await ev(`document.querySelector('[data-aic="web"]').disabled`), '그 밖의 제공사(Grok): 웹 검색 잠김(Claude·OpenAI 만)');
await clickIf('[data-act="ai-cancel"]');

// 6) my AI: 고장 연결 실패 → 사내 연결로 대체되어 답, 답한 연결 이름 표시
await click('[data-act="page"][data-id="my"]', 1500);
await setv('#inp', '안녕하세요 반가워요'); await click('[data-act="chat-send"]', 500);
// 고장 연결(닫힌 포트) 실패를 기다린 뒤 다음 연결로 넘어가므로 답이 올 때까지 기다린다
for (let i = 0; i < 60 && !(await body()).includes('사내 테스트 LLM · local-1'); i++) await sleep(500);
t = await body();
ok(t.includes('사내 모델이 답합니다'), 'my AI 답: 대체 순서로 사내 연결이 답함');
ok(t.includes('사내 테스트 LLM · local-1'), '답 말풍선에 실제로 답한 연결 이름 표시');

// 7) 사용량: 고장 연결 오류 1 이상, 사내 연결 호출 집계(답 스트림이 끝날 때까지 잠시 기다림)
await sleep(2000); await toAiTab();
t = await body();
ok(/오류 \d/.test(t) && /[1-9]\d*회/.test(t), '연결별 오늘 사용(호출·토큰·오류) 표시');


// 8) 설정 > 관리: 묶음 4개(직원·근태·회사 기준·로그) › 묶음 안 화면, AI 연결은 관리에 없음
await click('[data-act="set-sub"][data-id="admin"]', 1200);
const grps = await ev(`[...document.querySelectorAll('[data-act="adm-grp"]')].map(b=>b.firstChild.textContent.trim())`);
ok(JSON.stringify(grps) === JSON.stringify(['직원', '근태', '회사 기준', '로그·모니터링']), '관리 2단계 묶음 4개: ' + grps);
ok(!(await ev(`!!document.querySelector('[data-act="adm-tab"][data-id="ai"],[data-leaves~="ai"]')`)), '관리에 AI 연결 없음(AI·MCP 연결로 이동)');
await click('[data-act="adm-grp"][data-id="base"]');
const leaves = await ev(`[...document.querySelectorAll('.tabs-sub [data-act="adm-tab"]')].map(b=>b.textContent.trim())`);
ok(leaves.join() === '조직·근로제도,사업장·거래처,초과·보상 규칙,PJT 인건비 기준' && (await ev(`document.querySelector('.crumb').innerText`)).includes('회사 기준'), '회사 기준 묶음 안 화면 4개 + 경로 표시');
await click('[data-act="adm-tab"][data-id="rule"]'); await click('[data-act="adm-grp"][data-id="people"]'); await click('[data-act="adm-grp"][data-id="base"]');
ok(await ev(`document.querySelector('.tabs-sub .tab.on')?.dataset.id === 'rule'`), '묶음을 다시 누르면 마지막으로 본 화면(초과·보상 규칙)');
await click('[data-act="adm-grp"][data-id="log"]');
ok(!(await ev(`!!document.querySelector('.tabs-sub')`)) && (await body()).includes('감사'), '화면이 하나인 묶음(로그)은 화면 탭 없이 바로 표시');
await login('u_tl'); await click('[data-act="page"][data-id="set"]'); await click('[data-act="set-sub"][data-id="admin"]');
const og = await ev(`[...document.querySelectorAll('[data-act="adm-grp"]')].map(b=>b.dataset.leaves)`);
ok(JSON.stringify(og) === JSON.stringify(['staff', 'chk week leave']), '조직 관리자: 직원(직원·인사정보) · 근태(확인·현황·연차) 묶음만');
if (process.env.SHOT) {          // 화면 확인용(선택): SHOT=경로.png
  const { writeFileSync } = await import('node:fs');
  await login('u_owner'); await toAiTab(); await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 1500, deviceScaleFactor: 1, mobile: false }); await sleep(500);
  writeFileSync(process.env.SHOT, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
}
ok(errors.length === 0, '스크립트 오류 없음 ' + (errors[0] || ''));
console.log(`${n}개 점검`);
ws.close(); proc.kill(); llm.close();
process.exit(process.exitCode || 0);
