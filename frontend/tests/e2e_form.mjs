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

  // 5) v5.5b 묶음 번호가 있는 하루 일정 → 날짜·시각·회의실·함께할 사람 칸. 이어진 '조직도…회의실' 말은 그 일정 수정. (저장 버튼은 누르지 않고 "취소"로 닫음)
  await post('/calendar/events', { events: [{ date: '2026-11-30', time: '15:00', end: '16:00', title: '내부미팅', scope: '내부', kind: '사내미팅', series: 's_one', spanFrom: '2026-11-30', spanTo: '2026-11-30' }] });
  await say('월요일 내부미팅 일정 수정', 3500);
  ok(await ev(`['date','time','end','room','people'].every(k => ${CARD}.querySelector('[data-actv="'+k+'"]')) && !${CARD}.innerText.includes('여러 날 일정은')`), '하루 일정(묶음 번호 있음) → 날짜·시각·회의실·함께할 사람 칸');
  bt = await botTexts(2);
  ok(bt.some(x => x.includes('제목·날짜·시각·회의실·함께할 사람')), '안내가 카드 칸과 같음: ' + JSON.stringify(bt));
  await say('조직도에서 참석 대상자 지정하고 싶다. 회의실도 예약 병행', 3500);
  bt = await botTexts(3);
  ok(await ev(`(() => { const cs = [...document.querySelectorAll('#m-chat .card')]; return cs.at(-1).innerText.includes('내부미팅') && !!cs.at(-1).querySelector('[data-actv="room"]') && cs.at(-2).innerText.includes('새 카드로 바뀜'); })()`), '이어진 말 → 같은 일정 수정 카드, 이전 카드는 바뀜: ' + JSON.stringify(bt));
  ok(!bt.some(x => x.startsWith('[card:entry')) && bt.some(x => x.includes('조직도에서 선택')), '새 등록 양식 없음, 조직도 안내');
  await ev(`${CARD}.querySelector('[data-act="op-toggle"]').click()`); await sleep(1200);
  await ev(`(()=>{const e=${CARD}.querySelector('[data-opq]'); e.value='박지훈'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(500);
  ok(await ev(`!!${CARD}.querySelector('[data-act="op-pick"]')`), '[조직도에서 선택] → 조직 트리 검색');
  await ev(`${CARD}.querySelector('[data-act="op-pick"]').click()`); await sleep(500);
  ok(await ev(`${CARD}.querySelector('[data-actv="people"]').value.includes('박지훈')`), '조직도에서 고른 사람 → 함께할 사람 칸');
  await setAct('room', '10층 그린룸');
  await shot('form-event-people');
  await say('취소', 1500);
  ok((await cardText()).includes('취소함'), '"취소" → 수정 카드 닫힘');
  ok((await api('/calendar/events?start=2026-11-30&end=2026-11-30')).some(e => e.title === '내부미팅' && !e.people && !e.room), '저장 없음(회의실·참석자 그대로)');
  await say('내일 일정 등록해 줘', 3500);
  await ev(`${LAST}.querySelector('[data-act="op-toggle"]').click()`); await sleep(800);
  await ev(`(()=>{const e=${LAST}.querySelector('[data-opq]'); e.value='박지훈'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(500);
  await ev(`${LAST}.querySelector('[data-act="op-pick"]').click()`); await sleep(500);
  ok(await ev(`${LAST}.querySelector('[data-ef="people"]').value.includes('박지훈') && !!${LAST}.querySelector('[data-ef="room"]')`), '등록 양식에도 조직도 선택·회의실');
  await say('취소', 1500);
  ok((await lastText()).includes('취소함'), '등록 양식 "취소"로 닫힘');

  // 6) v5.5c 여러 날·반복 일정도 카드에서 날짜·시각을 고친다(캘린더 화면으로 보내지 않음). 저장 버튼은 누르지 않는다.
  const span = [{ date: '2026-12-01', time: '13:00', end: '24:00' }, { date: '2026-12-02', time: '', end: '', allDay: true }, { date: '2026-12-03', time: '00:00', end: '12:00' }];
  await post('/calendar/events', { events: span.map(e => ({ ...e, title: '연말 워크숍', scope: '내부', kind: '일반', series: 's_ws', spanFrom: '2026-12-01', spanTo: '2026-12-03' })) });
  await say('연말 워크숍 일정 수정', 3500);
  ok(await ev(`${CARD}.querySelector('[data-actv="date"]')?.value === '2026-12-01' && ${CARD}.querySelector('[data-actv="endDate"]')?.value === '2026-12-03' && ${CARD}.querySelector('[data-actv="time"]')?.value === '13:00' && ${CARD}.querySelector('[data-actv="end"]')?.value === '12:00'`), '여러 날 일정 → 시작일·종료일·첫날 시작·마지막 날 종료 칸');
  ok(!(await cardText()).includes('캘린더근태'), '캘린더근태 화면 안내 없음');
  await say('취소', 1500);
  const wk = ['2026-12-07', '2026-12-14', '2026-12-21'];
  await post('/calendar/events', { events: wk.map(d => ({ date: d, time: '10:00', end: '11:00', title: '주간 점검', scope: '내부', kind: '사내미팅', series: 's_wk', spanFrom: wk[0], spanTo: wk.at(-1) })) });
  await say('주간 점검 일정 수정', 3500);
  ok(await ev(`${CARD}.querySelectorAll('[data-actv="scope"]').length === 2 && ${CARD}.querySelector('[data-actv="scope"][value="all"]').checked && !!${CARD}.querySelector('[data-actv="date"]')`), '반복 일정 → 이 회차만 / 오늘 이후 전체 고르기 + 날짜·시각 칸');
  await ev(`(()=>{const e=${CARD}.querySelector('[data-actv="scope"][value="one"]'); e.checked=true; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(400);
  ok((await cardText()).includes('이 회차만 고칩니다'), '"이 회차만" 고르면 안내가 바뀜');
  await shot('form-repeat');
  await say('취소', 1500);
  ok((await api('/calendar/events?start=2026-12-01&end=2026-12-21')).filter(e => e.series === 's_wk' && e.time === '10:00').length === 3, '저장 없음');

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
