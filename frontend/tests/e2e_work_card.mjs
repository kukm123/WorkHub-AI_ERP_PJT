// my AI 근무 기록 카드(v4.91) 점검(실제 Edge): "오늘 근무기록은?" · "이번 주 근무 현황" · "이번 달 근무는?" · /근무 주간
// → AI 를 거치지 않고 시계열 카드. 다른 사람 이름·명령형("출근할게")은 카드로 가로채지 않는다.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_work_card.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9367;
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
const click = async (sel, wait = 500) => { const r = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!r) throw new Error('없음: ' + sel); await sleep(wait); };
const typeInp = async t => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); };
const sendText = async (t, wait = 2000) => { await typeInp(t); await click('[data-act="chat-send"]', wait); };
const cards = () => ev(`document.querySelectorAll('#m-chat .card.wk').length`);
const lastCard = () => ev(`[...document.querySelectorAll('#m-chat .card.wk')].pop()?.innerText || ''`);
const shot = async name => { if (!SHOTS) return; const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64')); };
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await click('[data-act="login"][data-uid="u_me"]', 2500);

  await sendText('오늘 근무기록은?');
  let c = await lastCard();
  ok((await cards()) === 1 && c.includes('근무 기록 · 오늘') && c.includes('11/27(금)'), '"오늘 근무기록은?" → 오늘 카드');
  ok(/근무 중이세요|근무했습니다|기록이 없습니다/.test(c), '오늘 카드에 합계 문장: ' + c.split('\n').pop());
  await shot('work-today');

  await sendText('이번 주 근무 현황');
  c = await lastCard();
  const rows = await ev(`[...document.querySelectorAll('#m-chat .card.wk')].pop().querySelectorAll('.wk-row').length`);
  ok(c.includes('근무 기록 · 이번 주') && c.includes('(월)') && c.includes('(금)') && rows === 5 && c.includes('합계'), `"이번 주 근무 현황" → 월~금 ${rows}줄 + 합계`);
  await shot('work-week');

  await sendText('이번 달 근무는?');
  c = await lastCard();
  ok(c.includes('근무 기록 · 11월') && c.includes('(1~10일)') && c.includes('(11~20일)') && c.includes('(21~말일)') && c.includes('이번 달 합계'), '"이번 달 근무는?" → 10일 구간 3줄 + 합계');
  await shot('work-month');

  const before = await cards();
  await sendText('/근무 주간');
  ok((await cards()) === before + 1 && (await lastCard()).includes('이번 주'), '/근무 주간 → 주간 카드');

  const n0 = await cards();
  await sendText('박지훈 과장 오늘 근무 기록', 3000);
  ok((await cards()) === n0, '다른 사람(과장) 질문은 카드로 가로채지 않음(AI 로)');
  await sendText('오늘 출근 기록해줘', 3000);
  ok((await cards()) === n0, '명령형("기록해줘")은 카드로 가로채지 않음');

  // 출근(시간만 기록) 뒤 2시간 지나 다시 물으면 → 시계열에 출근 줄 + "근무 중이세요"
  await ev(`fetch('/attendance/punch',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({kind:'in',samples:[]})}).then(r=>r.status)`);
  await ev(`fetch('/dev/clock',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({now:'2026-11-27T11:00:00'})}).then(r=>r.status)`);
  await sendText('오늘 근무는?');
  c = await lastCard();
  const ev1 = await ev(`[...document.querySelectorAll('#m-chat .card.wk')].pop().querySelectorAll('.wk-ev').length`);
  ok(ev1 === 1 && c.includes('09:00') && c.includes('출근') && c.includes('근무 중이세요') && c.includes('2.0h'), `출근 뒤 → 시계열 1줄(09:00 출근) + "현재 2.0h 근무 중이세요": ${c.replace(/\n/g, ' / ')}`);
  await shot('work-today-open');

  // v4.92 장소를 누르면 지도가 열리고, 다시 누르면 닫힘(좌표 있는 기록만 버튼)
  await ev(`import('/js/chat/messages.js').then(M => { M.card({ type: 'work', data: { scope: 'today', date: '2026-11-27', dow: '금', open: true, worked: 66,
    entries: [{ t: '07:50', kind: 'in', kind_name: '출근', place: '미등록지', status: '정상', lat: 37.5219, lng: 126.9245 },
              { t: '08:34', kind: 'field', kind_name: '외근', place: '본사', status: '정상', lat: 37.5351, lng: 126.9028 },
              { t: '09:00', kind: 'in', kind_name: '출근', place: '시간만 기록', status: '정상', lat: null, lng: null }] } });
    dispatchEvent(new Event('wh:render')); return 1; })`);
  await sleep(800);
  const lastWk = `[...document.querySelectorAll('#m-chat .card.wk')].pop()`;
  ok(await ev(`${lastWk}.querySelectorAll('.wk-place').length === 2`), '좌표 있는 기록만 장소가 버튼(시간만 기록은 글자)');
  ok((await lastCard()).includes('미등록지') && (await lastCard()).includes('외근 · 본사'), '장소 이름은 짧게(미등록지 · 본사)');
  await ev(`${lastWk}.querySelectorAll('.wk-place')[1].click(); 1`); await sleep(1500);
  ok(await ev(`!!${lastWk}.querySelector('.wk-map.leaflet-container') && ${lastWk}.querySelectorAll('.wk-map').length === 1`), '[본사] 누르면 그 줄 아래 지도 열림');
  await shot('work-today-map');
  await ev(`${lastWk}.querySelectorAll('.wk-place')[0].click(); 1`); await sleep(1200);
  ok(await ev(`${lastWk}.querySelectorAll('.wk-map').length === 1 && ${lastWk}.querySelectorAll('.wk-place')[0].getAttribute('aria-expanded') === 'true'`), '[미등록지] 누르면 그쪽 지도로 바뀜');
  await ev(`${lastWk}.querySelectorAll('.wk-place')[0].click(); 1`); await sleep(800);
  ok(await ev(`${lastWk}.querySelectorAll('.wk-map').length === 0`), '같은 장소를 다시 누르면 지도 닫힘');

  // v4.94 지난주 · N월 마지막 주 · 지난달 · 소정 미달 주도 카드로(AI 를 거치지 않음)
  const parsed = await ev(`import('/js/chat/commands.js').then(C => JSON.stringify([
    '지난주 근무 현황?', '10월 마지막주 근무 현황은?', '11월 둘째주 근무', '지난달 근무 기록', '10월 근무 현황',
    '내가 소정근로시간을 못채운 주가 있는가? 11월 이후', '최근 4주 근무 미달 있어?', '12월 3일 근무 기록', '/근무 지난주'].map(C.workScope)))`);
  ok(parsed === JSON.stringify([{ scope: 'week', off: -1 }, { scope: 'week', month: 10, nth: 'last' }, { scope: 'week', month: 11, nth: 2 },
    { scope: 'month', off: -1 }, { scope: 'month', month: 10 }, { scope: 'short', since: 11 }, { scope: 'short', weeks: 4 }, null, { scope: 'week', off: -1 }]),
  '기간 해석(지난주·N월 마지막/둘째 주·지난달·N월·미달·날짜는 AI 로): ' + parsed);

  await sendText('지난주 근무 현황?');
  c = await lastCard();
  ok(c.includes('근무 기록 · 지난주 11/16(월)~11/22(일)') && c.includes('합계'), '"지난주 근무 현황?" → 지난주 카드');
  await shot('work-lastweek');
  await sendText('10월 마지막주 근무 현황은?');
  c = await lastCard();
  ok(c.includes('10/26(월)~11/1(일)'), '"10월 마지막주" → 10/26~11/1 주 카드');
  await sendText('지난달 근무 기록');
  c = await lastCard();
  ok(c.includes('근무 기록 · 10월') && c.includes('10월 합계') || c.includes('앱 사용 전'), '"지난달 근무 기록" → 10월 카드');
  await sendText('내가 소정근로시간을 못채운 주가 있는가? 11월 이후');
  c = await lastCard();
  const wkRows = await ev(`${lastWk}.querySelectorAll('.wk-wk').length`);
  ok(c.includes('소정 미달 주') && wkRows === 5 && c.includes('진행 중') && /못 채운 주/.test(c), `"소정 못 채운 주? 11월 이후" → 주별 ${wkRows}줄 + 판정`);
  await shot('work-short');

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
