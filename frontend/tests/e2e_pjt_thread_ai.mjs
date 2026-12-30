// v5.7b my AI 프로젝트 대화 스레드 조회·확인 카드로 글 올리기(실제 Edge, AI 없음 = 서버 규칙 경로).
// 스레드 목록·스레드 글(작성자·시각)·답글 스레드는 할 일 대신 스레드로 답하고, 글은 [올리기]·"네" 뒤에만 그 스레드에 올라간다.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00) → node frontend/tests/e2e_pjt_thread_ai.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9399;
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
const cardText = () => ev(`${CARD}?.innerText || ''`);
const actBtn = async (what, wait = 1200) => { const r = await ev(`(()=>{const b=${CARD}?.querySelector('[data-act="act-do"][data-do="${what}"]'); if(!b) return false; b.click(); return true;})()`); if (!r) throw new Error('버튼 없음: ' + what); await sleep(wait); };
const setAct = (k, v) => ev(`(()=>{const e=${CARD}.querySelector('[data-actv="${k}"]'); if(!e) return false; if(e.type==='checkbox') e.checked=${JSON.stringify(!!v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); return true;})()`);
const post = (path, body) => ev(`fetch(${JSON.stringify(path)},{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:${JSON.stringify(JSON.stringify(body))}}).then(r=>r.json())`);

const msgs = async () => (await api('/projects/p_demo1')).msgs || [];
const lastBot = async () => (await botTexts(3)).filter(x => !x.startsWith('[card')).pop() || '';
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);

  // 1) 내 스레드 → 스레드 이름(할 일 건수가 아님)
  await say('현재 진행되는 프로젝트에 내 스레드는?');
  let t = await lastBot();
  ok(t.includes('# 인프라 기술') && t.includes('# 전체') && t.includes('스레드'), '"내 스레드는?" → 스레드 이름: ' + t.slice(0, 120));
  ok(!/내 할일 \d/.test(t), '할 일 건수로 대신 답하지 않음');
  // 2) 스레드 목록(프로젝트 이름)
  await say('통합 ERP 고도화 프로젝트의 스레드 목록 보여줘');
  t = await lastBot();
  ok(t.includes('PJT-2026-014 통합 ERP 고도화 스레드 2개') && t.includes('# 인프라 기술'), '프로젝트 스레드 목록');
  // 3) 스레드 대화(작성자·시각)
  await say('인프라 기술 스레드에 무슨 대화가 있었어?');
  t = await lastBot();
  ok(t.includes('박지훈: 서버 증설 전에 DB 커넥션 풀') && t.includes('김서연: 동의해요') && /11-26 15:0\d/.test(t), '스레드 최근 글: 작성자·시각·내용');
  await shot('thread-read');
  // 4) 해야 할 것 연결 → 먼저 조회, 할 일 탭 안내·저장 없음
  const n0 = (await msgs()).length;
  await say('내 스레드에 해야되는거 연결해줘');
  t = await lastBot();
  ok(t.includes('# 인프라 기술') && !t.includes('[PJT수행] 화면에서') && !(await botTexts(3)).some(x => x.startsWith('[card')), '"해야되는거 연결해줘" → 조회만(할 일 탭 안내 없음, 카드 없음)');
  // 5) 글 올리기: 카드 → 저장 없음 → [올리기] → 그 스레드에
  await say('인프라 기술 스레드에 "커넥션 풀 점검 끝났습니다" 올려 줘');
  let c = await cardText();
  ok(c.includes('PJT 스레드에 글 올리기') && c.includes('# 인프라 기술') && await ev(`${CARD}.querySelector('textarea[data-actf="text"]').value === '커넥션 풀 점검 끝났습니다'`), '확인 카드: 프로젝트·스레드 + 올릴 글 칸');
  ok(await ev(`${CARD}.querySelector('[data-act="act-do"][data-do="run"]').textContent.trim() === '올리기'`), '버튼 이름 [올리기]');
  ok((await msgs()).length === n0, '카드만 뜨고 저장 없음');
  await shot('thread-card');
  await ev(`(()=>{const e=${CARD}.querySelector('textarea[data-actf="text"]'); e.value='커넥션 풀 점검 끝났습니다(최대 50)'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(300);
  await actBtn('run', 1800);
  let ms = await msgs();
  ok(ms.some(m => m.th === 't1' && m.who === 'u_me' && m.text === '커넥션 풀 점검 끝났습니다(최대 50)'), '[올리기] 뒤 # 인프라 기술 에 고친 글로 올라감');
  ok((await lastBot()).startsWith('글을 올렸습니다') && await ev(`!${CARD}.querySelector('[data-act="act-do"]:not([disabled])')`), '처리 결과 한 줄 + 카드 버튼 닫힘');
  // 6) "네"로 확인 / "취소"는 저장 없음
  await say('통합 ERP 고도화 전체 스레드에 "내일 10시 점검 회의" 올려 줘');
  ok((await cardText()).includes('# 전체'), '# 전체 스레드 카드');
  await say('네', 2000);
  ms = await msgs();
  ok(ms.some(m => m.th === 'main' && m.text === '내일 10시 점검 회의'), '"네" 뒤 # 전체에 올라감');
  const n1 = ms.length;
  await say('인프라 기술 스레드에 "올리지 않을 글" 올려 줘');
  await say('취소', 1500);
  ok((await msgs()).length === n1, '"취소"면 올라가지 않음');
  // 7) 내용 없이 → 카드 없이 조회 + 무엇을 올릴지 물음
  await say('인프라 기술 스레드에 글 올려줘');
  t = await lastBot();
  ok(t.includes('올릴 글 내용을 알려 주세요') && t.includes('# 인프라 기술'), '내용 없으면 스레드를 보여 주고 물음');
  // 8) 할 일은 그대로
  await say('통합 ERP 고도화 프로젝트 내 할 일 보여줘');
  t = await lastBot();
  ok(!t.includes('스레드') && t.length > 5, '할 일 질문은 스레드로 답하지 않음: ' + t.slice(0, 80));

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
