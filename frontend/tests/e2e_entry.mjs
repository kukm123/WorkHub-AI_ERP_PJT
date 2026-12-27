// my AI 일정·투두 등록 양식 카드(v4.96) 점검(실제 Edge): AI 가 낸 양식(entry.show)을 카드로 보여 주고
// [수정]으로 항목을 직접 고친 뒤 [입력]하면 기존 저장 API 로 들어간다. [취소]는 저장하지 않고, 새 양식이 오면 이전 양식은 '바뀜'.
// v5.0: 버튼 대신 채팅 "입력해"·"취소"로도 확인, AI 를 못 쓸 때만 화면 규칙(재고·PJT·근무)으로 조회.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_entry.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9368;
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
const show = e => ev(`import('/js/chat/entry.js').then(E => { E.show(${JSON.stringify(e)}); dispatchEvent(new Event('wh:render')); return 1; })`);
const say = async (t, wait = 2500) => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(t)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await sleep(150); await ev(`document.querySelector('[data-act="chat-send"]').click()`); await sleep(wait); };
const botTexts = (k = 4) => ev(`import('/js/chat/messages.js').then(M => M.todayList().filter(m => m.who === 'bot').slice(-${k}).map(m => m.kind === 'card' ? '[card:' + m.card.type + ':' + (m.card.state || '') + ']' : (m.text || '')))`);
const api = (path) => ev(`fetch(${JSON.stringify(path)},{headers:{Authorization:'Bearer '+localStorage.getItem('wh_token')}}).then(r=>r.json())`);

const SCHED = { type: 'schedule', scope: '외부', kind: '거래처 미팅', title: '견적 협의', start: '2026-11-30', end: '2026-11-30', startTime: '14:00', endTime: '15:00',
  allDay: false, client: '부산 고객사', room: '11층 1호기', vis: '전사', who: '', people: '', detail: '' };

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ }); await sleep(1500);
  await ev(`document.querySelector('[data-act="login"][data-uid="u_me"]').click()`); await sleep(2500);

  // 1) 일정 양식 → [수정]으로 제목·시각·회의실 고침 → [입력] → 서버에 저장
  await show(SCHED); await sleep(700);
  let t = await lastText();
  ok(t.includes('일정 등록') && t.includes('아직 저장되지 않았습니다') && t.includes('외부 · 거래처 미팅') && t.includes('14:00~15:00') && t.includes('부산 고객사'), '일정 양식 카드: 구분·종류·시간·거래처 표시');
  ok(await ev(`['run','edit','cancel'].every(d => ${LAST}.querySelector('[data-do="'+d+'"]'))`), '[입력][수정][취소] 버튼');
  await shot('entry-view');
  await btn('edit');
  ok(await ev(`${LAST}.querySelectorAll('[data-ef]').length >= 12`), '[수정] → 항목별 입력칸(구분·종류·제목·날짜·시각·거래처·회의실·공개 범위 …)');
  await setField('title', '견적 최종 협의'); await setField('startTime', '15:00'); await setField('endTime', '16:30'); await setField('room', '10층 라라');
  await shot('entry-edit');
  await btn('apply');
  t = await lastText();
  ok(t.includes('견적 최종 협의') && t.includes('15:00~16:30') && t.includes('10층 라라'), '수정 적용 → 고친 값으로 양식 갱신');
  await btn('edit'); await setField('client', ''); await btn('apply');
  ok((await lastText()).includes('거래처를 입력하세요') && await ev(`!!${LAST}.querySelector('[data-ef]')`), '규칙 위반(거래처 빈칸)은 수정 화면에 남아 안내');
  ok(await ev(`${LAST}.querySelector('[data-ef="title"]').value === '견적 최종 협의'`), '안내 뒤에도 고치던 값 유지');
  await setField('client', '부산 고객사'); await btn('apply');
  await btn('run', 1500);
  t = await lastText();
  ok(t.includes('입력함') && !t.includes('아직 저장되지'), '[입력] → 입력함');
  const evs = await api('/calendar/events?start=2026-11-30&end=2026-11-30');
  ok(evs.some(e => e.title === '견적 최종 협의' && e.time === '15:00' && e.end === '16:30' && e.room === '10층 라라' && e.client === '부산 고객사' && e.kind === '거래처 미팅'), '서버 일정에 저장됨(고친 값 그대로)');
  await shot('entry-done');

  // 2) 회의실 중복 → 입력 실패 안내(서버 검사), 카드는 그대로
  await show({ ...SCHED, title: '겹치는 회의', start: '2026-11-30', end: '2026-11-30', startTime: '16:00', endTime: '17:00', room: '10층 라라', kind: '사내미팅', scope: '내부', client: '' });
  await sleep(600); await btn('run', 1500);
  t = await lastText();
  ok(t.includes('이미 예약') && !t.includes('입력함'), '회의실 중복은 서버가 막고 카드에 안내');

  // 3) 새 양식이 오면 이전 양식은 '바뀜', [취소]는 저장 안 함
  await show({ ...SCHED, title: '다른 회의', room: '', kind: '사내미팅', scope: '내부', client: '', startTime: '09:00', endTime: '10:00', start: '2026-12-01', end: '2026-12-01' });
  await sleep(600);
  ok(await ev(`[...document.querySelectorAll('#m-chat .card.en')].at(-2).innerText.includes('새 양식으로 바뀜')`), '새 양식이 오면 입력 전 이전 양식은 "새 양식으로 바뀜"');
  await btn('cancel');
  ok((await lastText()).includes('취소함'), '[취소] → 취소함');
  ok(!(await api('/calendar/events?start=2026-12-01&end=2026-12-01')).some(e => e.title === '다른 회의'), '취소한 일정은 저장 안 됨');

  // 4) 투두: 다른 사람에게 지시·요청 — [수정]에서 담당 고르기 → [입력]
  const people = await api('/todo/assignees');
  await show({ type: 'todo', title: '견적 비교', date: '2026-11-27', due: '2026-12-04', detail: '', to: '', toName: '', wbs: 4 });
  await sleep(600);
  t = await lastText();
  ok(t.includes('투두 등록') && t.includes('내가 하는 일') && t.includes('4hr(WBS)'), '투두 양식: 담당 = 내가 하는 일, 표준 업무 시간');
  await btn('edit', 1200);
  ok(await ev(`${LAST}.querySelector('[data-ef="to"]').options.length`) === people.length + 1, '담당 목록 = 나 + 지시 가능한 사람(서버 권한)');
  await setField('to', people[0].id); await btn('apply');
  ok((await lastText()).includes(`${people[0].label}에게 지시·요청`), '담당을 바꾸면 "OOO에게 지시·요청"');
  await btn('run', 1500);
  t = await lastText();
  ok(t.includes('입력함') && t.includes(people[0].label), '[입력] → 입력함 · 상대 투두에도 들어감 안내');
  const td = await api('/todos');
  ok(td.some(x => x.title === '견적 비교' && x.to === people[0].id && x.due === '2026-12-04' && x.wbs === 4), '서버 투두에 지시 대상·기한·WBS 저장');
  await shot('entry-todo');

  // 5) 대화 이력: 입력 전 양식은 AI 에 한 줄로 넘어감(말로 고치기용)
  await show({ type: 'todo', title: '회의록 정리', date: '2026-11-27', due: '2026-11-27', detail: '', to: '', toName: '' });
  await sleep(500);
  const hist = await ev(`import('/js/chat/entry.js').then(E => { const m=[...document.querySelectorAll('#m-chat .card.en')].length; return E.historyText({ entry: { type:'todo', title:'회의록 정리', date:'2026-11-27', due:'2026-11-27', to:'' } }); })`);
  ok(hist.startsWith('[등록 양식 · 입력 전] 투두:') && hist.includes('제목=회의록 정리'), '이력 한 줄: ' + hist);

  // 6) v5.0 채팅 확인: 등록 양식이 떠 있을 때 "입력해" → [입력]과 같이 저장 + 한 줄 답
  await show({ type: 'todo', title: '채팅 입력 테스트', date: '2026-11-27', due: '2026-11-28', detail: '', to: '', toName: '' });
  await sleep(500);
  await say('입력해');
  t = await lastText();
  let bt = await botTexts(2);
  ok(t.includes('입력함') && bt.at(-1).startsWith('저장했습니다') && bt.at(-1).includes('채팅 입력 테스트'), '"입력해" → 입력함 + "저장했습니다 …" 한 줄: ' + bt.at(-1));
  let tds = await api('/todos');
  ok(tds.filter(x => x.title === '채팅 입력 테스트' && x.due === '2026-11-28').length === 1, '"입력해" → 서버 투두에 저장');
  await say('입력', 2500);
  tds = await api('/todos');
  ok(tds.filter(x => x.title === '채팅 입력 테스트').length === 1, '이미 입력한 양식은 "입력"을 다시 해도 또 저장하지 않음');

  // 7) "취소" → 저장하지 않음
  await show({ type: 'todo', title: '채팅 취소 테스트', date: '2026-11-27', due: '2026-11-27', detail: '', to: '', toName: '' });
  await sleep(500);
  await say('취소');
  bt = await botTexts(2);
  ok((await lastText()).includes('취소함') && String(bt.at(-1)).startsWith('등록하지 않았습니다.'), '"취소" → 취소함 + "등록하지 않았습니다."(닫은 양식 요약)');
  ok(!(await api('/todos')).some(x => x.title === '채팅 취소 테스트'), '"취소"한 투두는 저장 안 됨');

  // 8) 제안 카드(휴가 등)도 "취소"로 접는다(근태·휴가는 확인 없이 저장하지 않음)
  await ev(`import('/js/chat/messages.js').then(M => { M.card({ type: 'proposal', command: '/연차', args: '2026-12-03', summary: '12월 3일 연차 신청', state: '' }); dispatchEvent(new Event('wh:render')); })`);
  await sleep(400);
  await say('아니요');
  bt = await botTexts(2);
  ok(bt.at(-2) === '[card:proposal:cancel]' && String(bt.at(-1)).startsWith('진행하지 않았습니다.'), '제안 카드에 "아니요" → 취소 + 한 줄 답(닫은 제안 요약)');
  const lv = await api('/leaves');
  ok(!(Array.isArray(lv) ? lv : lv.items || []).some(x => x.date === '2026-12-03'), '취소한 휴가 제안은 신청 안 됨');

  // 9) AI 가 없는 서버: 자연어는 먼저 서버로 가고, 기본 응답일 때만 화면 규칙으로 조회(말투가 달라도)
  await say('재고 현황 알려줘', 3500);
  bt = await botTexts(2);
  ok(bt.some(x => x.includes('등록된 재고가 없습니다')) && !bt.some(x => x.includes("'재고 현황'이라고")), 'AI 없음 → "재고 현황 알려줘"도 재고 조회: ' + bt.join(' / '));
  await say('참여 중인 프로젝트 상태 알려줘', 4000);
  bt = await botTexts(3);
  ok(bt.some(x => x.startsWith('현재 PJT')), 'AI 없음 → "참여 중인 프로젝트 상태 알려줘"도 PJT 조회');
  await say('오늘 내 근태 알려줘', 3500);
  bt = await botTexts(2);
  ok(bt.at(-1) === '[card:work:]', 'AI 없음 → "오늘 내 근태 알려줘" → 근무 기록 카드');
  await shot('entry-chat');

  ok(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(n + '개 점검');
} finally {
  ws.close(); proc.kill();
}
