// v5.7c my AI 목록에서 고른 뒤 이어 묻기·구분 머리글·번호 목록 표시·경비 담기 답·말풍선 줄바꿈(실제 Edge, AI 없음 = 서버 규칙 경로).
// 저장이 일어나는 것은 경비 담기(기존 동작)와 확정 카드의 [경비 내역으로 확정]뿐이다(새 데이터 로컬 서버에서만).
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
const PORT = 9403;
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
const lastBot = async () => (await botTexts(4)).filter(x => !x.startsWith('[card')).pop() || '';
const LASTB = `[...document.querySelectorAll('#m-chat .bubble.md')].pop()`;
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 860, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);

  // 1) 프로젝트 목록 → 번호 목록(목록 기호 글자가 남지 않음) → "1번"
  await say('프로젝트 리스트 보자');
  ok(await ev(`${LASTB}.querySelectorAll('.mdol[data-act="chat-listpick"]').length === 3`), '번호 목록 3줄이 누를 수 있는 목록으로 그려짐');
  ok(await ev(`${LASTB}.innerText.includes('📁 PJT') && !${LASTB}.innerText.includes('**')`), '📁 PJT 머리글(굵게), ** 글자 없음');
  await shot('list');
  await say('1번');
  let t = await lastBot();
  ok(t.includes('PJT-2026-022 현장점검 모바일앱') && !t.includes('이해하지 못'), '"1번" → 1번 프로젝트로 이어 답함: ' + t.slice(0, 60));
  ok(await ev(`${LASTB}.querySelectorAll('.mdli').length >= 3 && !${LASTB}.innerText.includes('- 인건비')`), '"- " 줄은 목록(•)으로 그려짐');
  // 2) 예산 잔액은? → 여러 건이면 번호 목록 + 몇 번? → 목록 줄 누르기(= "2번")
  await say('예산 잔액은?');
  ok((await lastBot()).includes('몇 번 프로젝트'), '여러 건이면 몇 번인지 묻기');
  await ev(`${LASTB}.querySelector('.mdol[data-n="2"]').click()`); await sleep(2500);
  t = await lastBot();
  ok(t.includes('PJT-2026-014 통합 ERP 고도화') && t.includes('잔여 46,000,000원'), '목록 줄을 누르면 "2번"과 같게 → 2번 프로젝트 예산 잔액');
  ok((await botTexts(6)).length && await ev(`[...document.querySelectorAll('#m-chat .mine .bubble')].pop().innerText.trim() === '2번'`), '누른 줄은 내 말 "2번"으로 남음');
  await shot('pick');
  // 3) 투두·캘린더 같이 → 머리글 둘
  await say('이번주 내 투두와 캘린더 일정은?');
  t = await ev(`${LASTB}.innerText`);
  ok(t.includes('✅ 투두') && t.includes('📅 캘린더') && t.indexOf('✅') < t.indexOf('📅'), '✅ 투두 / 📅 캘린더 머리글을 나눠 답함');
  await say('연차 며칠 남았어');
  ok((await ev(`${LASTB}.innerText`)).startsWith('🏖️ 휴가'), '🏖️ 휴가 머리글');
  // 4) 경비 담기 → 💰 경비 + 그달 건수·합계, 결재는 체크 + 확정 카드 뒤에만
  await say('12/16 택시 12800원', 3000);
  t = await ev(`[...document.querySelectorAll('#m-chat .bubble.md')].map(b=>b.innerText).filter(x=>x.includes('💰')).pop() || ''`);
  ok(t.includes('💰 경비') && t.includes('12/16(수) 택시 12,800원') && t.includes('12월 담은 경비 1건 · 합계 12,800원'), '경비 담기 답: 💰 경비 + 그달 건수·합계: ' + t.slice(0, 80));
  ok((await api('/expenses')).items.length === 1, '담기는 기존처럼 바로 저장');
  await say('12월 경비 결재 올려 줘', 3000);
  ok((await lastBot()).includes('체크된 건이 없습니다') && !Object.keys((await api('/expenses')).months || {}).length, '체크 없이 결재 → 확정 안 됨');
  const it = (await api('/expenses')).items[0];
  await ev(`fetch('/expenses/${it.id}',{method:'PATCH',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({on:true})}).then(r=>r.json())`);
  await say('12월 경비 결재 올려 줘', 3000);
  ok((await cardText()).includes('경비 확정') && !Object.keys((await api('/expenses')).months || {}).length, '체크 뒤 확정 카드(아직 확정 전)');
  await actBtn('run', 2000);
  ok(Object.keys((await api('/expenses')).months || {}).includes('2026-12'), '[경비 내역으로 확정] 뒤에만 확정');
  // 5) 말풍선 줄바꿈: 단어 중간에서 끊지 않음
  ok(await ev(`(()=>{const b=${LASTB}; const s=getComputedStyle(b); return s.wordBreak==='keep-all' && (s.overflowWrap==='break-word'||s.overflowWrap==='anywhere');})()`), '.bubble.md: keep-all + overflow-wrap');
  ok(await ev(`(()=>{const b=[...document.querySelectorAll('#m-chat .mine .bubble')].pop(); return getComputedStyle(b).wordBreak==='keep-all';})()`), '내 말풍선도 keep-all');
  await shot('expense');

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
