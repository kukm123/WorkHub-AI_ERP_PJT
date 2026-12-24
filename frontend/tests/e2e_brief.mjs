// my AI 오늘 안내(v4.83) 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
// 사용: 새 데이터 + ANTHROPIC_API_KEY= + DEV_CLOCK=2026-11-27T09:00:00+09:00 로 서버를 띄운 뒤
//   node frontend/tests/e2e_pjt.mjs http://localhost:8000/ [스크린샷폴더]   (브라우저 경로 EDGE_PATH)
// 서버 데이터를 바꾸므로(결의 승인·완료 처리) 끝나면 데이터를 초기화한다.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9357', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9357/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pend = {}; const errors = []; const dialogs = [];
ws.addEventListener('message', m => {
  const d = JSON.parse(m.data);
  if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Page.javascriptDialogOpening') { dialogs.push(d.params.message); send('Page.handleJavaScriptDialog', { accept: true }); }
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
const text = () => ev('document.body.innerText');
const click = async sel => { const ok = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`); if (!ok) throw new Error('없음: ' + sel); await sleep(800); };

const clickIf = async sel => { if (await ev(`!!document.querySelector(${JSON.stringify(sel)})`)) await click(sel); };
// 설정 > 관리: 묶음(adm-grp) → 묶음 안 화면(adm-tab). 묶음에 화면이 하나면 화면 탭은 없다
const admTab = async id => { await click(`[data-act="adm-grp"][data-leaves~="${id}"]`); await clickIf(`[data-act="adm-tab"][data-id="${id}"]`); };
const setv = async (sel, v, evn = 'input') => { await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.focus(); if(e.type==='checkbox') e.checked=${JSON.stringify(v)}; else e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event(${JSON.stringify(evn)},{bubbles:true}));})()`); await sleep(350); };
const say = async v => { await setv('#pjt-inp', v); await ev(`document.getElementById('pjt-inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(1000); };
const toastT = () => ev(`document.getElementById('toast').textContent`);
const login = async uid => { if (await ev(`!!document.querySelector('[data-act="logout"]')`)) await click('[data-act="logout"]'); await click(`[data-act="login"][data-uid="${uid}"]`); };
async function shot(name, w = 1400) {
  if (!SHOTS) return;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}-${w}.png`), Buffer.from(r.result.data, 'base64'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
}
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);

const apiCall = (m, p, b) => ev(`import('/js/core/api.js').then(a => a.api(${JSON.stringify(m)}, ${JSON.stringify(p)}${b === undefined ? '' : ', ' + JSON.stringify(b)}))`);
await login('u_me');
await sleep(800);
let card = await ev(`document.querySelector('.card.brief')?.innerText || ''`);
ok(card.includes('오늘 안내') && card.includes('11월 27일(금)') && card.includes('김서연 차장님'), '그날 첫 화면 = 오늘 안내 카드');
ok(card.includes('오늘 일정') && card.includes('투두') && card.includes('주간 업무보고 작성') && card.includes('진행 중 PJT') && card.includes('통합 ERP 고도화'), '일정·투두·진행 중 PJT 표시');
ok(card.includes('승인 대기'), 'PM 은 승인 대기 건수');
ok(await ev(`document.querySelectorAll('.card.brief').length`) === 1, '한 번만');
// 일정·휴가가 있는 날: 대화를 지우면 오늘 안내를 다시 받음
await apiCall('POST', '/calendar/events', { events: [{ date: '2026-11-27', time: '14:00', end: '15:00', title: '고객 미팅', client: '대성건설' }] });
await apiCall('POST', '/leaves', { date: '2026-11-27', type: '연차', hours: 4, half: 'pm' });
await ev(`document.querySelector('[data-act="chat-clear"]').removeAttribute('data-confirm')`);
await click('[data-act="chat-clear"]'); await sleep(800);
card = await ev(`document.querySelector('.card.brief')?.innerText || ''`);
ok(card.includes('14:00~15:00') && card.includes('고객 미팅') && card.includes('대성건설'), '오늘 일정(시각·장소)');
ok(card.includes('오후 반차') && card.includes('13:00 퇴근') && card.includes('휴가가 있는 날'), '오늘 반차: 시각까지 안내(시차 근무 휴게 13시 기준)');
console.log('  카드: ' + card.replace(/\s+/g, ' ').slice(0, 300));
await shot('brief', 1400); await shot('brief', 390);
// [캘린더 ▾] → 카드 안에 한 달 캘린더가 펼쳐지고, [캘린더/근태로 이동]으로 넘어감
await apiCall('POST', '/ot-requests', { date: '2026-11-30', start: '19:00', end: '21:00', reason: '배포' });
await apiCall('POST', '/calendar/events', { events: [{ date: '2026-12-24', time: '10:00', title: '송년 회의' }] });
await click('[data-act="page"][data-id="att"]'); await click('[data-act="page"][data-id="my"]'); await sleep(500);
const cal = () => ev(`(document.querySelector('.card.brief .br-cal')?.innerText || '').replace(/\\s+/g, ' ')`);
const cell = d => ev(`(document.querySelector('.bm-c[data-d="${d}"]')?.innerText || '').replace(/\\s+/g, ' ')`);
ok(!(await cal()), '처음에는 접혀 있음');
await click('.card.brief [data-act="bm-toggle"]'); await sleep(700);
let k = await cal();
ok(k.includes('2026년 11월') && k.includes('캘린더/근태로 이동') && await ev(`document.querySelectorAll('.bm-c').length`) === 35 && await ev(`!!document.querySelector('.card.brief')`), '[캘린더] → 화면을 옮기지 않고 카드 안에 11월 한 달이 펼쳐짐');
ok((await cell('2026-11-27')).includes('반차') && (await cell('2026-11-27')).includes('일정') && (await cell('2026-11-30')).includes('연장'), '날짜 칸에 반차·일정·연장 뱃지');
ok(k.includes('11/27(금)') && k.includes('고객 미팅') && k.includes('신청 반차 오후'), '오늘 내용이 아래에 보임');
await click('.bm-c[data-d="2026-11-30"]'); ok((await cal()).includes('신청 연장 19:00~21:00 · 배포'), '날짜를 누르면 그날 내용');
for (const w of [1400, 820, 360]) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 800, deviceScaleFactor: 1, mobile: w < 1000 }); await sleep(400);
  ok(await ev(`(() => { const c = document.querySelector('.card.brief').getBoundingClientRect(), b = document.querySelector('.br-cal').getBoundingClientRect(); return b.left >= c.left && b.right <= c.right && c.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth && ![...document.querySelectorAll('.bm-c')].some(e => e.scrollWidth > e.clientWidth + 1); })()`), `${w}px: 캘린더가 말풍선 안에 들어옴`);
}
await shot('brief-cal', 1400); await shot('brief-cal', 390);
await click('.br-cal [data-act="bm-nav"][data-d="1"]'); await sleep(600);
ok((await cal()).includes('2026년 12월') && (await cell('2026-12-24')).includes('일정'), '다음 달로 넘김');
await click('.br-cal [data-act="bm-nav"][data-d="1"]'); await sleep(600); ok((await cal()).includes('2027년 1월'), '해가 바뀌어도 넘어감');
await click('.br-cal [data-act="bm-nav"][data-d="0"]'); await sleep(600); ok((await cal()).includes('2026년 11월'), '[오늘] → 이번 달');
// 대화가 길어도 누른 자리에서 스크롤이 튀지 않음
await ev(`import('/js/chat/messages.js').then(M => { for (let i = 0; i < 12; i++) M.bot('긴 대화 ' + i); dispatchEvent(new Event('wh:render')); })`); await sleep(400);
await ev(`document.getElementById('m-chat').scrollTop = 60`); await click('.bm-c[data-d="2026-11-27"]');
ok(await ev(`document.getElementById('m-chat').scrollTop`) === 60, '날짜를 눌러도 대화 스크롤이 그대로');
await click('.card.brief [data-act="bm-toggle"]'); ok(!(await cal()), '다시 누르면 접힘');
await click('.card.brief [data-act="bm-toggle"]'); await sleep(600);
await click('.br-cal [data-act="page"][data-id="att"]'); await sleep(500);
ok(await ev(`!!document.getElementById('cal-pane')`), '[캘린더/근태로 이동] → 캘린더근태 화면');
// 캘린더근태에서 신청하고 돌아오면 my AI 주간 캘린더에도 바로 보임
await setv('#ot-d', '2026-12-01'); await setv('#ot-r', '점검'); await click('[data-act="ot-add"]'); await sleep(800);
await click('[data-act="page"][data-id="my"]'); await sleep(1500);
ok(/연장 18:00~20:00/.test(await ev(`document.querySelector('.m-week').innerText.replace(/\\s+/g, ' ')`)), '캘린더근태에서 신청 → my AI 로 돌아오면 바로 표시');
await click('.br-pjt');
ok((await text()).includes('PJT-2026-014') || (await text()).includes('통합 ERP 고도화'), 'PJT 줄을 누르면 그 프로젝트 방으로');
// 새로 고침해도 다시 안 생김(같은 날)
await click('[data-act="page"][data-id="my"]'); await sleep(600);
ok(await ev(`document.querySelectorAll('.card.brief').length`) === 1, '같은 날 다시 들어와도 한 번만');
ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
ws.close(); proc.kill();
console.log(`${n}개 확인`);
