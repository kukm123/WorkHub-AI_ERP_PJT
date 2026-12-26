// my AI 주간 캘린더 점검(실제 Edge, AI 없음): 휴가·보상휴가·연장(신청/승인)·일정·마감 투두 표시, 승인·반려 실시간 반영.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_weekboard.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9387;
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

const say = async (v, wait = 1800) => {
  await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
  await sleep(wait);
};
/** v5.2 저장되는 슬래시(/연차·/연장 등)는 제안 카드를 먼저 띄운다: 보내고 '네'로 확인 */
const sayGo = async (v, wait = 1800) => { await say(v, wait); await say('네', wait); };
const api = (path, method = 'GET', uid = null, body = null) => ev(`(async()=>{let tk=localStorage.getItem('wh_token'); const uid=${JSON.stringify(uid)}, body=${JSON.stringify(body)};
  if(uid) tk=(await (await fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid})})).json()).token;
  return (await fetch(${JSON.stringify(path)},{method:'${method}',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tk},...(body?{body:JSON.stringify(body)}:{})})).json()})()`);
const until = async (x, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (await ev(x).catch(() => false)) return true; await sleep(250); } return false; };
/** 11/22(일)부터 2주: 그 날짜 칸의 글 */
const START = Date.UTC(2026, 10, 22);
const dayJs = d => `(document.querySelectorAll('.m-week .wb-day')[${Math.round((Date.parse(d + 'T00:00:00Z') - START) / 864e5)}]?.innerText || '').replace(/\\s+/g, ' ')`;
const day = d => ev(dayJs(d));
const shows = (d, s, ms = 8000) => until(`${dayJs(d)}.includes(${JSON.stringify(s)})`, ms);
const gone = (d, s, ms = 8000) => until(`!${dayJs(d)}.includes(${JSON.stringify(s)})`, ms);

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ });
  const btn = `document.querySelector('[data-act="login"][data-uid="u_me"]')`;
  await until('!!' + btn); await ev(btn + '.click()'); await until(`document.querySelectorAll('.m-week .wb-day').length === 14`); await sleep(1500);

  await sayGo('/연차 12/1'); ok(await shows('2026-12-01', '신청 휴가 연차'), '연차 신청 → 그 날짜에 [신청][휴가] 연차');
  await sayGo('/보상휴가 12/3 2시간'); ok(await shows('2026-12-03', '신청 보상휴가 2시간'), '보상휴가(시간) 신청 → [신청][보상휴가] 2시간');
  await sayGo('/연장 12/2 18:00~20:00 사유 배포 작업'); ok(await shows('2026-12-02', '신청 연장 18:00~20:00'), '연장 신청 → [신청][연장] 시간');
  await api('/calendar/events', 'POST', null, { events: [{ date: '2026-12-02', time: '14:00', title: '고객사 미팅' }] });
  await api('/todos', 'POST', null, { title: '회의록 정리', due: '2026-12-02' });
  await say('/도움말'); await shows('2026-12-02', '회의록 정리');
  const mix = await day('2026-12-02');
  ok(/연장 18:00~20:00.*14:00 고객사 미팅.*투두 회의록 정리/.test(mix), '같은 날: 연장 → 일정 → 마감 투두 순서로 함께 표시');
  ok(await ev(`[...document.querySelectorAll('.wb-todo')].some(e => e.innerText.includes('회의록 정리'))`), '아래 투두 목록은 그대로');
  await shot('requested');

  // 관리자가 승인·반려하면 화면을 누르지 않아도 바뀐다
  const lv = await api('/leaves'), ot = await api('/ot-requests');
  const id1 = lv.find(l => l.date === '2026-12-01').id, id3 = lv.find(l => l.date === '2026-12-03').id;
  await api(`/admin/leaves/${id1}/approve`, 'POST', 'u_fm'); ok(await shows('2026-12-01', '승인 휴가 연차'), '연차 승인 → 누르지 않아도 [승인]으로');
  await api(`/admin/ot-requests/${ot[0].id}/approve`, 'POST', 'u_fm'); ok(await shows('2026-12-02', '승인 연장 18:00~20:00'), '연장 승인 → 누르지 않아도 [승인]으로');
  await api(`/admin/leaves/${id3}/reject`, 'POST', 'u_fm'); ok(await gone('2026-12-03', '보상휴가'), '반려된 보상휴가는 사라짐');
  await shot('approved');

  await sayGo('/오전반차 12/4'); ok(await shows('2026-12-04', '신청 반차 오전'), '반차 신청 → [신청][반차] 오전');
  const half = (await api('/leaves')).find(l => l.date === '2026-12-04').id;
  await api(`/leaves/${half}/cancel`, 'POST'); await say('/도움말'); ok(await gone('2026-12-04', '반차'), '취소한 신청은 사라짐');

  // 하루에 많으면 5줄까지, 나머지는 '외 N건'
  await api('/calendar/events', 'POST', null, { events: ['09:00', '10:00', '11:00', '13:00'].map((time, i) => ({ date: '2026-12-02', time, title: '회의' + (i + 1) })) });
  await say('/도움말'); ok(await shows('2026-12-02', '외 2건'), '하루 7건 → 5줄 + 외 2건');
  ok((await day('2026-12-02')).includes('승인 연장'), '많아도 연장·휴가가 먼저 보임');
  await ev(`document.querySelector('.m-week [data-act="wb-toggle"]') && [...document.querySelectorAll('.wb-todo')].find(e => e.innerText.includes('회의록 정리')).click()`);
  ok(await until(`!(document.querySelector('.m-week').innerText.includes('회의록 정리')) && ${dayJs('2026-12-02')}.includes('외 1건')`), '투두 완료 → 날짜 칸과 목록에서 빠짐');
  await ev(`document.querySelector('.m-week [data-act="wb-nav"][data-d="1"]').click()`); await sleep(1200);
  ok(await until(`(document.querySelectorAll('.m-week .wb-day')[2]?.innerText || '').replace(/\\s+/g,' ').includes('승인 휴가 연차')`), '다음 주로 넘겨도 같은 날짜에 표시');
  ok(await ev(`(() => { const q = c => document.querySelector('.m-week .wb-st.' + c); const c = e => getComputedStyle(e).backgroundColor; return !!q('k-leave') && !!q('k-ot') && c(q('k-leave')) !== c(q('k-ot')) && c(q('k-ot')) !== c(q('ok')); })()`), '종류 뱃지: 휴가·연장이 서로 다른 색, 상태 뱃지와도 구분');
  ok(await ev(`getComputedStyle(document.querySelector('.m-strip')).display === 'none'`), '넓은 화면에서는 띠를 숨김');

  // 휴대폰: 머리말 아래 한 주 띠 → 날짜 누르면 펼침 → 2주 전체 서랍
  for (const w of [360, 420, 820]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: w === 820 ? 1100 : 780, deviceScaleFactor: 2, mobile: true }); await sleep(500);
    const g = await ev(`(() => { const r = s => document.querySelector(s).getBoundingClientRect(), h = r('.m-head'), s = r('.m-strip'), c = r('#m-chat'), f = r('.m-foot');
      return { order: h.bottom <= s.top + 1 && s.bottom <= c.top + 1 && c.bottom <= f.top + 1, w: s.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth, h: s.height, chat: c.height, foot: f.bottom <= innerHeight + 1,
        cut: [...document.querySelectorAll('.ws-day')].some(e => e.querySelector('.ws-b').scrollWidth > e.clientWidth + 1), week: getComputedStyle(document.querySelector('.m-week')).display }; })()`);
    ok(g.order && g.w && g.foot && !g.cut && g.week === 'none', `${w}px: 머리말 → 주간 띠 → 대화 → 입력창 순서, 넘침 없음 (띠 ${Math.round(g.h)}px, 대화 ${Math.round(g.chat)}px)`);
    await shot('mobile-' + w);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true }); await sleep(400);
  const tap = async (sel, ms = 900) => { await ev(`document.querySelector(${JSON.stringify(sel)}).click()`); await sleep(ms); };
  const stripT = () => ev(`document.querySelector('.m-strip').innerText.replace(/\\s+/g, ' ')`);
  ok(/12\/5|11\/29/.test(await stripT()) && (await stripT()).includes('이번 주'), '다음 주로 넘긴 상태면 기간과 [이번 주] 표시');
  await tap('.ws-day[data-d="2026-12-02"]');
  ok(/승인 연장 18:00~20:00 · 배포 작업/.test(await stripT()) && (await stripT()).includes('고객사 미팅'), '날짜를 누르면 그날 내용이 펼쳐짐(연장 사유 포함)');
  await shot('mobile-open');
  await tap('[data-act="wb-full"]');
  ok(await ev(`(() => { const e = document.querySelector('.m-week.open'), r = e.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.left >= 0 && e.querySelectorAll('.wb-day').length === 14 && e.innerText.includes('투두'); })()`), '[2주 전체 · 투두] → 옆 서랍, 화면 안에 들어옴');
  await shot('mobile-full');
  await tap('.m-scrim'); ok(await ev(`!document.querySelector('.m-week.open')`), '바깥을 누르면 서랍 닫힘');
  await tap('.ws-day[data-d="2026-12-02"]'); ok(await ev(`!document.querySelector('.ws-open')`), '같은 날짜를 다시 누르면 접힘');
  await tap('.m-strip [data-act="wb-nav"][data-d="0"]', 1500); ok(await ev(`!!document.querySelector('.ws-day.today') && !document.querySelector('.ws-away')`), '[이번 주] → 오늘이 있는 주로');
  await sayGo('/연차 11/27'); ok(await until(`document.querySelector('.ws-day.today .ws-b').innerText.includes('휴가')`), '휴대폰에서 신청하면 띠에 바로 뱃지');
  ok(!errors.length, '화면 예외 없음 ' + errors.join(' | '));
} finally {
  await send('Browser.close').catch(() => { }); proc.kill();
}
console.log(`\n점검 ${n}건`);
process.exit(process.exitCode || 0);
