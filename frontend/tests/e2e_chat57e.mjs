// v5.7e 재점검(실제 Edge, 새 데이터 로컬 서버, AI 키 없음 = 규칙 답): 서버 조회 허용이 꺼진 사용자가 캘린더근태 탭을 열기 전 투두 질문 → 오늘 안내 카드와 같은 투두,
// 탭을 연 뒤 같은 질문 → 남은 할 일 2개. 프로젝트 스레드 목록 번호가 프로젝트를 넘어 이어지고, 두 번째 줄을 누르면 그 줄(통합 ERP 고도화 # 전체)이 열림. 저장 버튼은 누르지 않는다.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00) → node frontend/tests/e2e_chat57c.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9407;
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://localhost:${PORT}/json`)).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') { const x = d.params.exceptionDetails; errors.push((x.exception?.description || x.text) + ' @' + (x.url || '') + ':' + x.lineNumber); }
  if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const shot = async name => { if (!SHOTS) return; const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };
const LAST = `[...document.querySelectorAll('#m-chat .card.en')].pop()`;
const lastText = () => ev(`${LAST}?.innerText || ''`);
const btn = async (what, wait = 900) => { const r = await ev(`(()=>{const b=${LAST}?.querySelector('[data-act="entry-do"][data-do="${what}"]'); if(!b) return false; b.click(); return true;})()`); if (!r) throw new Error('버튼 없음: ' + what); await sleep(wait); };
const setField = (k, v) => ev(`(()=>{const e=${LAST}.querySelector('[data-ef="${k}"]'); if(!e) return false; if(e.type==='checkbox') e.checked=${JSON.stringify(!!v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return true;})()`);
const say = async (t, wait = 2500) => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); await ev(`document.querySelector('[data-act="chat-send"]').click()`); await sleep(wait); };
const botTexts = (k = 4) => ev(`import('/js/chat/messages.js').then(M => M.todayList().filter(m => m.who === 'bot').slice(-${k}).map(m => m.kind === 'card' ? '[card:' + m.card.type + ':' + (m.card.state || '') + ']' : (m.text || '')))`);
const api = (path) => ev(`fetch(${JSON.stringify(path)},{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json())`);
const CARD = `[...document.querySelectorAll('#m-chat .card')].pop()`;
const lastBot = async () => (await botTexts(4)).filter(x => !x.startsWith('[card')).pop() || '';
const LASTB = `[...document.querySelectorAll('#m-chat .bubble.md')].pop()`;
const page = async id => { await ev(`document.querySelector('[data-act="page"][data-id="${id}"]').click()`); await sleep(1500); };
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 860, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);
  ok(!(await ev(`import('/js/core/state.js').then(m => !!m.S.user.ai_share)`)), '김서연: my AI 서버 조회 허용 꺼짐(기본)');
  const brief = await ev(`(document.querySelector('#m-chat .card')?.innerText || '')`);
  ok(brief.includes('투두 2개') && brief.includes('고객사 견적서 검토'), '오늘 안내 카드: ✅ 투두 2개 남음');
  // 1) 캘린더근태 탭을 열기 전
  await say('오늘 할 일 알려줘');
  let t = await lastBot();
  ok(!t.includes('남은 할 일이 없습니다') && t.includes('오늘 안내 기준 남은 할 일 2개') && t.includes('고객사 견적서 검토') && t.includes('주간 업무보고 작성'), '탭 열기 전: 오늘 안내와 같은 투두 2개 — ' + t.split('\n')[1]);
  await say('이번주 내 투두와 캘린더 일정은?');
  t = await ev(`${LASTB}.innerText`);
  ok(t.includes('✅ 투두') && t.includes('📅 캘린더') && !t.includes('남은 할 일이 없습니다') && !t.includes('일정이 없습니다'), '투두·캘린더 같이: "없습니다"라고 하지 않음');
  ok(t.includes('확인할 수 없습니다') && t.includes('캘린더근태 탭을 한 번 열면'), '화면에 없는 일정은 "아직 확인할 수 없음" 안내');
  await shot('before-att');
  // 2) 캘린더근태 탭을 연 뒤
  await page('att'); await page('my');
  await say('오늘 할 일 알려줘');
  t = await lastBot();
  ok(t.includes('남은 할 일 2개입니다') && !t.includes('오늘 안내 기준') && t.includes('고객사 견적서 검토') && t.includes('주간 업무보고 작성'), '탭을 연 뒤: 남은 할 일 2개(탭 자료)');
  await shot('after-att');
  // 3) 프로젝트 스레드 목록 → 두 번째 줄 누르기 / '3번'
  await ev(`document.querySelector('[data-act="logout"]').click()`); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_jh"]').click()`); await sleep(2500);
  await say('프로젝트 스레드 보여줘');
  const rows = await ev(`[...${LASTB}.querySelectorAll('.mdol')].map(e => e.dataset.n + '|' + e.innerText.replace(/\\s+/g, ' '))`);
  ok(rows.length === 3 && rows[0].startsWith('1|1.') && rows[1].startsWith('2|2. # 전체 · PJT-2026-014 통합 ERP 고도화') && rows[2].startsWith('3|3. # 인프라 기술'), '번호가 프로젝트를 넘어 1·2·3, 줄에 프로젝트 이름');
  await shot('threads');
  await ev(`${LASTB}.querySelectorAll('.mdol')[1].click()`); await sleep(2500);
  t = await lastBot();
  ok(t.includes('PJT-2026-014 통합 ERP 고도화 # 전체') && !t.includes('현장점검'), '두 번째 줄을 누르면 통합 ERP 고도화 # 전체 — ' + t.split('\n')[1]);
  ok(await ev(`[...document.querySelectorAll('#m-chat .mine .bubble')].pop().innerText.trim() === '2번'`), '누른 줄 = 내 말 "2번"');
  await shot('thread-pick');
  await say('3번');
  ok((await lastBot()).includes('# 인프라 기술'), '같은 목록 다음 "3번" → 세 번째 줄(# 인프라 기술)');
  // 4) 그대로인 것: 프로젝트 목록 → 1번
  await say('프로젝트 리스트 보자');
  await say('1번');
  ok((await lastBot()).includes('PJT-2026-022 현장점검 모바일앱'), '프로젝트 리스트 → "1번" 그대로');
  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
