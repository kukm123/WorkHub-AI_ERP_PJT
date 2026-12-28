// v5.5 채팅 등록·수정을 입력 양식으로도(실제 Edge, AI 없음 = 서버 규칙 경로): 빠진 항목이 있으면 받은 값을 채운 빈칸 양식,
// 투두·일정 수정 카드는 고른 대상의 현재 값을 채운 입력 칸. 저장은 [입력]·[실행]·"입력" 뒤에만(새 데이터 서버에서 실제로 눌러 본다).
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00) → node frontend/tests/e2e_form.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9374;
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

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);

  // 1) 일정 등록: 제목·시간이 빠지면 받은 날짜를 채운 빈칸 양식 → 빈칸이면 안내 → 채워 [입력] → 저장
  await say('다음 주 월요일 일정 등록해 줘', 3500);
  let t = await lastText();
  let bt = await botTexts(2);
  ok(await ev(`${LAST}.querySelectorAll('[data-ef]').length >= 12`) && t.includes('빠진 항목') && t.includes('제목'), '빠진 항목이 있으면 입력 칸이 열린 빈칸 양식');
  ok(await ev(`${LAST}.querySelector('[data-ef="start"]').value === '2026-11-30'`), '말한 날짜(다음 주 월요일)는 미리 채움');
  ok(await ev(`!!${LAST}.querySelector('[data-do="formrun"]') && !!${LAST}.querySelector('[data-do="cancel"]') && !${LAST}.querySelector('[data-do="apply"]')`), '빈칸 양식 버튼은 [입력][취소]');
  ok(bt.some(x => x.includes('양식에 바로 적고')), '답에 양식 안내 한 줄: ' + JSON.stringify(bt));
  await shot('form-schedule');
  await btn('formrun');
  ok((await lastText()).includes('제목을 입력하세요') && await ev(`!!${LAST}.querySelector('[data-ef]')`), '빈칸 그대로 [입력] → 안내만, 양식 유지');
  await setField('title', '주간 보고'); await setField('startTime', '10:00'); await setField('endTime', '11:00');
  await btn('formrun', 1500);
  t = await lastText();
  ok(t.includes('입력함'), '채운 뒤 [입력] → 입력함');
  let evs = await api('/calendar/events?start=2026-11-30&end=2026-11-30');
  ok(evs.some(e => e.title === '주간 보고' && e.time === '10:00' && e.end === '11:00'), '서버 일정에 저장됨');

  // 2) 투두 등록: 제목 없이 → 빈칸 양식 → 적고 채팅 "입력" → 저장 / 다른 빈칸 양식은 "취소"로 닫힘
  await say('투두 추가해 줘', 3500);
  ok(await ev(`!!${LAST}.querySelector('[data-ef="title"]')`) && (await lastText()).includes('투두 등록'), '"투두 추가해 줘" → 투두 빈칸 양식');
  await setField('title', '출장 보고서 정리');
  await say('입력', 2000);
  ok((await lastText()).includes('입력함'), '양식에 적고 채팅 "입력" → 입력함');
  ok((await api('/todos')).some(x => x.title === '출장 보고서 정리'), '서버 투두에 저장됨');
  await say('투두 등록해 줘', 3500);
  await say('취소', 1500);
  bt = await botTexts(2);
  ok((await lastText()).includes('취소함') && bt.at(-1) === '등록하지 않았습니다.', '빈칸 양식 "취소" → 닫힘(빈 요약 없이): ' + JSON.stringify(bt));

  // 3) 투두 수정: 새 값을 말하지 않아도 현재 값이 채워진 양식 → 고쳐 [실행]
  await post('/todos', { title: '견적 초안', due: '2026-12-01' });
  await say('견적 초안 투두 수정할래', 3500);
  t = await cardText();
  ok(t.includes('투두 수정') && await ev(`${CARD}.querySelector('[data-actv="title"]')?.value === '견적 초안' && ${CARD}.querySelector('[data-actv="due"]')?.value === '2026-12-01'`), '투두 수정 카드에 현재 값 양식');
  bt = await botTexts(2);
  ok(bt.some(x => x.includes('카드 양식에 적고')), '새 값이 없을 때 안내: ' + JSON.stringify(bt));
  await shot('form-todo-edit');
  await actBtn('run');
  ok((await cardText()).includes('바꿀 값을 양식에 적어') && !(await cardText()).includes('실행함'), '안 고치고 [실행] → 안내만');
  await setAct('title', '견적 최종안'); await setAct('due', '2026-12-02');
  await actBtn('run', 1500);
  bt = await botTexts(2);
  ok(bt.some(x => x.includes('투두를 고쳤습니다') && x.includes('견적 최종안')), '[실행] → 고침 안내: ' + JSON.stringify(bt));
  const td = (await api('/todos')).find(x => x.title === '견적 최종안');
  ok(td && td.due === '2026-12-02', '서버 투두 제목·기한 바뀜');

  // 4) 일정 수정: 말로 준 시각이 미리 채워짐 → 날짜도 양식에서 바꿔 [실행] / 종일 체크 시 시각 칸 잠금
  await post('/calendar/events', { events: [{ date: '2026-11-30', time: '15:00', end: '16:00', title: '고객 점검', scope: '내부', kind: '사내미팅' }] });
  await say('월요일 고객 점검 일정 4시로 바꿔 줘', 3500);
  ok(await ev(`${CARD}.querySelector('[data-actv="time"]')?.value === '16:00' && ${CARD}.querySelector('[data-actv="end"]')?.value === '17:00' && ${CARD}.querySelector('[data-actv="date"]')?.value === '2026-11-30'`), '말로 준 4시가 양식에 미리 채워짐');
  await setAct('allDay', true); await sleep(400);
  ok(await ev(`${CARD}.querySelector('[data-actv="time"]').disabled && ${CARD}.querySelector('[data-actv="end"]').disabled`), '종일 체크 → 시각 칸 잠금');
  await setAct('allDay', false); await sleep(400);
  await setAct('date', '2026-12-01');
  await shot('form-event-edit');
  await actBtn('run', 1500);
  evs = await api('/calendar/events?start=2026-12-01&end=2026-12-01');
  ok(evs.some(e => e.title === '고객 점검' && e.time === '16:00' && e.end === '17:00'), '서버 일정이 12/1 16:00~17:00 으로 옮겨짐');
  ok(!(await api('/calendar/events?start=2026-11-30&end=2026-11-30')).some(e => e.title === '고객 점검'), '원래 날짜에는 없음');

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
