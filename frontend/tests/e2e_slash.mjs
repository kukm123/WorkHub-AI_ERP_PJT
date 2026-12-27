// v5.2 슬래시·확인 흐름 점검(실제 Edge, AI 없음): 조회 슬래시는 바로, 저장 슬래시는 제안 카드(확인 전 저장 안 함),
// v5.3 /업무 /일보 초안 카드, 묻는 중 '취소', 확인 카드 '아니오', 출근 확인 카드 '취소'([실행]·[예]는 누르지 않는다),
// 머리말 [대시보드], /bot/stream 실패 시 화면 규칙, 수정 중 등록 양식의 '입력해'.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_slash.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9395;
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
const say = async (v, wait = 1500) => {
  await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
  await sleep(wait);
};
const chatText = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
// 화면 밖 말풍선은 innerText 에 빠질 수 있어 저장된 메시지(글·카드 제목)로 본다
const store = () => ev(`import('/js/chat/messages.js').then(M => M.todayList().map(m => [m.text || '', m.card?.title || '', m.card?.text || '', m.card?.state || ''].join(' ')).join('\\n'))`);
const cards = () => ev(`document.querySelectorAll('#m-chat .card').length`);
const bot = () => ev('window.__bot');
const mine = () => ev(`import('/js/chat/messages.js').then(M => M.todayList().filter(m => m.who === 'me').map(m => m.text))`);
const api = path => ev(`fetch(${JSON.stringify(path)},{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json())`);
const until = async (x, ms = 8000) => { for (let t = 0; t < ms; t += 250) { if (await ev(x).catch(() => false)) return true; await sleep(250); } return false; };
const clear = async () => { await ev(`import('/js/chat/messages.js').then(M => { M.clear(); dispatchEvent(new Event('wh:render')); })`); await sleep(500); };
// /bot/stream 호출 수를 센다. fail=true 면 그 요청을 500 으로 실패시킨다(서버·네트워크 장애 흉내).
const HOOK = `(()=>{ if (window.__hooked) return; window.__hooked = 1; window.__bot = 0; window.__fail = false; const f = window.fetch.bind(window);
  window.fetch = (u, o) => { if (String(u).includes('/bot/stream')) { window.__bot++; if (window.__fail) return Promise.resolve(new Response('boom', { status: 500 })); } return f(u, o); }; })()`;

try {
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);
  await ev(HOOK); await clear();

  // 1) 조회 슬래시는 화면이 바로(AI 호출 없음)
  let c0 = await cards(), t0 = '';
  await say('/근무 주간');
  ok(await cards() > c0 && (await chatText()).includes('이번 주') && await bot() === 0, '/근무 주간 → 근무 기록 카드, AI 호출 없음');
  c0 = await cards(); await say('/근무 지난주');
  ok(await cards() > c0 && await bot() === 0, '/근무 지난주 → 근무 기록 카드, AI 호출 없음');
  c0 = await cards(); await say('/근무 지지난주');
  const wk = await ev(`import('/js/chat/messages.js').then(M => { const c = M.todayList().filter(m => m.card?.type === 'work').pop()?.card?.data || {}; return c.scope + ' ' + c.rel + ' ' + c.mon; })`);
  ok(await cards() > c0 && wk === 'week -2 2026-11-09' && await bot() === 0, '/근무 지지난주 → 지지난주(11/9 주) 카드(오늘 카드 아님), AI 호출 없음 ' + wk);
  c0 = await cards(); await say('/근무 엊그제');
  ok(await cards() === c0 && (await store()).includes('알 수 없는 기간입니다: 엊그제'), '/근무 모르는 기간 → 쓸 수 있는 기간 안내(오늘 카드로 바꾸지 않음)');
  await say('/업무 배포 점검', 2000); await say('/일보', 2000);
  t0 = await store();
  ok(t0.includes('업무 기록') && t0.includes('일일 업무보고') && t0.includes('2026-11-27(금) 일일 업무보고') && await bot() === 0, '/업무 · /일보 → 초안 확인 카드(AI 호출 없음)');
  ok(!(await api('/worklogs')).length, '/업무 · /일보 → 저장 안 됨');
  await say('취소'); ok((await chatText()).includes('진행하지 않았습니다') && !(await api('/worklogs')).length, "확인 카드에 '취소' → 저장하지 않음");
  await say('/자동출퇴근');
  ok((await chatText()).includes('자동 출퇴근 · 지금 설정') && (await chatText()).includes('지금 적용 중인 자동 출퇴근 설정입니다') && await bot() === 0, '인자 없는 /자동출퇴근 → 조회 말투의 설정 카드');
  await say('/PJT');
  ok((await chatText()).includes('PJT-2026-022') && await bot() === 0, '/PJT → 내 프로젝트 조회');
  await shot('views');

  // 2) 저장되는 슬래시는 확인 없이 저장하지 않는다
  await clear(); await say('/연차 2026-12-28', 2500);
  let t = await chatText();
  ok(t.includes('my AI 제안') && t.includes('12/28(월) 연차 1일 신청') && t.includes('아직 실행되지 않았습니다'), '/연차 2026-12-28 → 제안 카드(잔여 미리 보기)');
  ok(!(await api('/leaves')).some(l => l.date === '2026-12-28') && await bot() === 0, '/연차 2026-12-28 → 저장 안 됨, AI 호출 없음');
  await say('취소'); ok((await chatText()).includes('진행하지 않았습니다') && !(await api('/leaves')).some(l => l.date === '2026-12-28'), "'취소' → 저장하지 않음");
  await say('/연차'); ok((await chatText()).includes('언제 쓰실지 날짜를 알려 주세요'), '/연차 날짜 없음 → 날짜를 묻는다');
  await say('취소'); t = await chatText();
  ok(t.includes('알겠습니다. 진행하지 않을게요.') && !t.includes('연장') && await bot() === 0, "묻는 중 '취소' → 그 질문만 접는다(AI 호출 없음, 앞의 다른 요청을 꺼내지 않음)");
  await say('/반차'); ok((await chatText()).includes('오전반차인가요, 오후반차인가요?'), '/반차 → 오전·오후와 날짜를 묻는다');
  await say('/오후반차 12/29', 2500); ok((await chatText()).includes('12/29(화) 오후반차 0.5일 신청'), '/오후반차 → 제목 0.5일');
  await say('네', 2500); ok((await api('/leaves')).some(l => l.date === '2026-12-29'), "'네' → 그때 저장");
  await clear(); await say('/연장 12/2 2시간 배포 작업', 2500);
  t = await chatText(); ok(t.includes('my AI 제안') && t.includes('사유: 배포 작업') && !(await api('/ot-requests')).length, "/연장 … 배포 작업 → '사유' 없이도 사유, 저장 전 제안");
  await say('네', 2500); ok((await api('/ot-requests')).some(r => r.date === '2026-12-02' && r.reason === '배포 작업'), "'네' → 사유와 함께 신청");
  await clear(); await say('/자동출퇴근 끄기', 2000);
  t = await chatText(); ok(t.includes('my AI 제안') && t.includes('자동 출퇴근 설정 바꾸기: 끄기') && !t.includes('저장함'), '인자 있는 /자동출퇴근 → 저장 전 제안 카드');
  await say('취소'); ok(!(await chatText()).includes('저장함'), "'취소' → 설정 그대로");
  await shot('proposals');

  // 3) 머리말 [대시보드]는 '/대시보드' 말풍선을 남기지 않는다
  await clear(); await ev(`document.querySelector('[data-act="chat-chip"][data-say="/대시보드"]').click()`); await sleep(2500);
  ok(!(await mine()).includes('/대시보드'), "머리말 [대시보드] → '/대시보드' 말풍선 없음");
  await ev(`document.querySelector('.dlg [data-dlg="no"], .dash-close, [data-act="dash-close"]')?.click()`).catch(() => { }); await sleep(400);
  await send('Page.navigate', { url: URL_ }); await sleep(2500); await ev(HOOK);

  // 4) /bot/stream 이 실패해도 화면 규칙으로 조회
  await clear(); await ev('window.__fail = true');
  c0 = await cards(); await say('이번 주 근무 기록 보여줘', 2500);
  t = await chatText();
  ok(await bot() >= 1 && await cards() > c0 && !t.includes('⚠'), '스트림 실패 → 화면 규칙으로 근무 기록 카드(오류 말풍선은 지움)');
  await ev('window.__fail = false');

  // 5) 수정 중인 등록 양식에 '입력해'
  await clear();
  await ev(`import('/js/chat/entry.js').then(E => { E.show({ type: 'todo', title: '보고서 초안', date: '2026-11-27', due: '2026-11-28', detail: '', to: '', toName: '' }); dispatchEvent(new Event('wh:render')); })`); await sleep(600);
  await ev(`[...document.querySelectorAll('#m-chat .card.en [data-do="edit"]')].pop().click()`); await sleep(600);
  const setTitle = v => ev(`(()=>{const e=[...document.querySelectorAll('#m-chat .card.en [data-ef="title"]')].pop(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); return 1;})()`);
  await setTitle(''); await say('입력해');
  t = await chatText(); ok(t.includes('아직 고치는 중이에요') && t.includes('제목을 입력하세요'), "수정 중(제목 빈칸) '입력해' → 저장하지 않고 한 줄 안내");
  await setTitle('보고서 초안 v2'); await say('입력해', 2000);
  t = await chatText(); ok(t.includes('저장했습니다') && t.includes('입력함'), "수정을 마친 값으로 '입력해' → 적용 후 저장");
  const td = await api('/todos'); ok(JSON.stringify(td).includes('보고서 초안 v2'), '서버에 저장된 투두');
  await shot('entry-edit');

  // 6) 확인 카드(투두 완료): 대상 고르기 → 채팅 '아니오' 는 아무것도 바꾸지 않는다([실행]은 누르지 않는다)
  await clear();
  await ev(`fetch('/todos',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({title:'택배 발송'})}).then(r=>r.json())`);
  const pv = await ev(`fetch('/me/actions/preview',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({kind:'todo_done',query:'택배'})}).then(r=>r.json())`);
  ok(pv.action?.items?.length === 1 && pv.action.pick === 0, '투두 완료 미리 보기 → 대상 1건(저장 없음)');
  await ev(`import('/js/chat/actions.js').then(A => { A.show(${JSON.stringify(pv.action || {})}); dispatchEvent(new Event('wh:render')); })`); await sleep(600);
  t = await chatText(); ok(t.includes('my AI 확인 · 투두 완료') && t.includes('택배 발송') && t.includes('아직 처리되지 않았습니다'), '확인 카드 표시');
  await shot('action-card');
  await say('아니오'); t = await chatText();
  ok(t.includes('진행하지 않았습니다') && t.includes('취소함') && !(await api('/todos')).some(x => x.title === '택배 발송' && x.done), "확인 카드에 '아니오' → 완료 처리 안 됨");

  // 7) 출퇴근 [예][아니오] 카드에 채팅 '취소' → 그 카드가 취소된다
  await clear(); await say('/출근', 3000);
  const asking = await ev(`import('/js/chat/messages.js').then(M => { const l = M.todayList().filter(m => m.card?.type === 'ask'); return l.length && !l[l.length-1].card.state; })`);
  if (asking) {
    const b0 = await bot();
    await say('취소', 1500); t = await store();
    ok(t.includes('취소했습니다. 기록하지 않았습니다.') && await bot() === b0, "출근 확인 카드에 '취소' → 기록하지 않음(AI 호출 없음)");
  } else ok(true, '출근 확인 카드가 뜨지 않는 환경(건너뜀)');

  // 8) v5.4 '취소'는 아직 열린 가장 최근 카드 하나씩: 연차 제안 → 일정 양식 / 일보 → 업무 기록 초안
  const openCards = () => ev(`import('/js/chat/messages.js').then(M => M.todayList().filter(m => m.kind === 'card' && ['entry','proposal','action','explist'].includes(m.card.type) && (!m.card.state || m.card.state === 'edit') && !(m.card.type === 'explist' && m.card.confirmed)).map(m => m.card.type))`);
  await clear(); await say('내일 오후 3시에 테스트 일정 잡아줘', 2500); await say('/연차 2026-11-30', 2500);
  ok(JSON.stringify(await openCards()) === '["entry","proposal"]', '일정 양식 + 연차 제안 카드가 열림 ' + JSON.stringify(await openCards()));
  await say('취소'); ok(JSON.stringify(await openCards()) === '["entry"]', "첫 '취소' → 연차 제안만 닫힘");
  await say('취소'); t = await store();
  ok(!(await openCards()).length && t.includes('등록하지 않았습니다'), "두 번째 '취소' → 일정 양식도 닫힘(앞 카드)");
  ok(!(await api('/leaves')).some(l => l.date === '2026-11-30') && !(await api('/calendar/events?start=2026-11-28&end=2026-11-28')).length, '두 카드 모두 저장 없음');
  await shot('cancel-two');
  await clear(); await say('/업무 배포 점검', 2000); await say('/일보', 2000); await say('취소'); await say('취소');
  ok(!(await openCards()).length && !(await api('/worklogs')).length, "/업무 · /일보 뒤 '취소' 두 번 → 두 초안 모두 닫힘, 저장 없음");
  await say('취소'); ok((await store()).includes('지금 취소할 열린 카드가 없습니다'), "열린 카드가 없으면 '취소'는 그렇게 말한다(이전 신청을 취소했다고 하지 않음)");

  // 9) /경비 목록 카드 '취소' → 확정 버튼 잠김, 확정 없음
  await clear(); await say('/경비', 2000); await say('취소', 1200);
  t = await chatText();
  ok((await store()).includes('경비 목록을 닫았습니다') && !(await ev(`!!document.querySelector('#m-chat [data-act="exp-ok"]')`)), "/경비 뒤 '취소' → [경비 내역으로 확정] 사라짐");
  ok(!Object.keys((await api('/expenses')).months || {}).length, '경비 확정 없음');

  // 10) AI 없이도: /투두 바로 목록, 자연어 투두 완료 → 확인 카드
  await clear(); const b1 = await bot(); await say('/투두', 1500);
  ok((await store()).includes('남은 투두') && await bot() === b1, '/투두 → 서버 목록 바로(AI 호출 없음)');
  await say('투두 하나 완료 처리해 줘', 2500);
  ok((await openCards()).includes('action') && !(await api('/todos')).some(x => x.done), "AI 없이 '투두 하나 완료 처리해 줘' → 완료 확인 카드(완료 안 됨)");
  await say('취소');

  // 11) v5.4b 카드 없는 새 답 뒤의 '취소'는 앞의 오래된 카드를 닫지 않는다 · 조회 문장은 카드 없이 · 고치기 말은 경비로 담지 않음
  await clear(); await say('/연차 2026-11-30', 2500);
  await say('업무 기록 있어?', 2500);
  ok(JSON.stringify(await openCards()) === '["proposal"]', "'업무 기록 있어?' → 새 카드 없음(조회 답) " + JSON.stringify(await openCards()));
  await say('취소', 1200); t = await store();
  ok(t.includes('지금 취소할 열린 카드가 없습니다') && JSON.stringify(await openCards()) === '["proposal"]', "조회 답 뒤 '취소' → 앞의 연차 제안은 그대로(닫았다고 하지 않음)");
  const e0 = ((await api('/expenses')).items || []).length;
  await say('11/16 택시 경비를 15000원으로 고쳐 줘', 2500);
  ok(((await api('/expenses')).items || []).length === e0 && !(await openCards()).includes('action'), "'…15000원으로 고쳐 줘' → 새 경비로 담지 않음, 카드 없음");
  ok(!(await api('/leaves')).some(l => l.date === '2026-11-30'), '연차 저장 없음');

  ok(!errors.length, '화면 예외 없음 ' + errors.join(' | '));
  console.log(`\n점검 ${n}건`);
} finally { ws.close(); proc.kill(); }
