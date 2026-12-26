// 챗봇 신청(휴가·연장·경비) 점검(실제 Edge, AI 없음): 날짜·시간 해석, 연장 겹침·사유·취소·승인 알림, 지난 날짜 주의,
// 예비 응답의 제안, 경비 중복·승인취소·빼기·0건 확정.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_requests.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9377;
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
const chatText = () => ev(`document.getElementById('m-chat')?.innerText || ''`);
const api = (path, method = 'GET', uid = null) => ev(`(async()=>{let tk=localStorage.getItem('wh_token'); const uid=${JSON.stringify(uid)};
  if(uid) tk=(await (await fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid})})).json()).token;
  return (await fetch(${JSON.stringify(path)},{method:'${method}',headers:{Authorization:'Bearer '+tk}})).json()})()`);
const until = async (x, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (await ev(x).catch(() => false)) return true; await sleep(250); } return false; };
const seen = (s, ms = 8000) => until(`(document.getElementById('m-chat')?.innerText||'').includes(${JSON.stringify(s)})`, ms);
/** 마지막으로 보이는 그 버튼을 누르고, 확인창이 뜨면 확인한다 */
const press = async sel => {
  await ev(`[...document.querySelectorAll('#m-chat ${sel}')].pop().click()`); await sleep(400);
  await ev(`document.querySelector('[data-dlg="yes"]')?.click()`); await sleep(1300);
};
const last = () => ev(`[...document.querySelectorAll('#m-chat .card')].pop()?.innerText || ''`);
const clear = async () => { await ev(`import('/js/chat/messages.js').then(M => { M.clear(); dispatchEvent(new Event('wh:render')); })`); await sleep(300); };

try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: true });
  await send('Page.navigate', { url: URL_ });
  const btn = `document.querySelector('[data-act="login"][data-uid="u_me"]')`;
  await until('!!' + btn); await ev(btn + '.click()'); await until(`!!document.getElementById('inp')`); await sleep(1500);

  // 1) 해석 규칙(화면 모듈을 그대로 불러 확인)
  const p = await ev(`Promise.all([import('/js/chat/commands.js'), import('/js/chat/expense.js')]).then(([c, x]) => { const b = '2026-11-27'; const o = a => c.parseOvertime(a, b); return {
    d: ['11/25', '12/24', '3/1', '어제', '11월 25일'].map(t => c.parseDate(t, b)), jan: c.parseDate('12/30', '2027-01-05'),
    o: [o('30분'), o('1시간 30분'), o('12/2 18:00 ~ 21:00'), o('어제 2'), o('12/8 3시간 사유 배포 2차 작업'), o('밥'), o('12월 2일 4시간'), o('1.5'), o('12/2 1.5'), o('12.2 3'), o('2시간 야간 배포')],
    kb: x.parse('[KB]11/26 18:20\\n1*2*카드 승인\\n스타벅스\\n6,100원\\n누적 500,000원', b), sh: x.parse('[Web발신]\\n신한카드(1234)승인 김*연\\n45,000원 일시불\\n11/26 12:30\\n김밥천국\\n누적1,234,560원', b),
    c: x.parse('[Web발신]\\n신한카드(1234)승인취소 김*연\\n45,000원 일시불\\n11/26 13:30\\n김밥천국', b),
    y: x.parse('어제 택시비 2만원 경비 담아줘', b), w: x.parse('11/24 커피 5,500', b, true), n: x.parse('11/24 커피 5,500', b, false), z: x.parse('식대 45,000원 경비 신청', b) }; })`);
  ok(p.d.join() === '2026-11-25,2026-12-24,2027-03-01,2026-11-26,2026-11-25' && p.jan === '2026-12-30', '연도 없는 날짜: 최근 지난 날은 올해, 오래 지난 날만 다음 해');
  ok(p.o[0].hours === 0.5 && p.o[1].hours === 1.5 && p.o[2].range?.join() === '1080,1260' && p.o[3].date === '2026-11-26' && p.o[6].hours === 4, '연장: 30분 · 1시간 30분 · 띄어 쓴 시간 범위 · 어제');
  ok(p.o[4].hours === 3 && p.o[4].reason === '배포 2차 작업' && /밥/.test(p.o[5].error || '') && p.o[10].hours === 2 && p.o[10].reason === '야간 배포', "연장: 사유는 따로 읽고, 시간 뒤 남은 글은 '사유' 없이도 사유, 시간이 없으면 추측하지 않음");
  ok(p.o[7].hours === 1.5 && p.o[7].date === '2026-11-27' && p.o[8].hours === 1.5 && p.o[8].date === '2026-12-02' && p.o[9].hours === 3 && p.o[9].date === '2026-12-02', '연장: 1.5 는 1월 5일이 아니라 1.5시간');
  ok(p.kb.label === '스타벅스' && p.sh.label === '김밥천국' && p.c.cancelled === true && !p.sh.cancelled, '결제 문자: KB 형식 가게 이름, 승인취소 구분');
  ok(p.y.date === '2026-11-26' && p.y.amt === 20000 && p.y.label === '택시비' && p.w.amt === 5500 && !p.n && !p.z, '경비 한 줄: 어제 · 2만원 · "원" 생략은 /경비 뒤에서만, 날짜 없으면 담지 않음');

  // 2) 연장: 사유 저장 · 겹침 · 취소 · 승인 알림 · 근무시간 주의
  await sayGo('/연장 2 사유 배포 작업'); await seen('연장근무 신청');
  let c = await last();
  ok(c.includes('11/27(금) 19:00~21:00') && c.includes('사유: 배포 작업') && c.includes('신청 취소'), '연장 카드에 사유와 [신청 취소]');
  ok((await api('/ot-requests'))[0].reason === '배포 작업', '사유가 서버에 저장됨');
  await sayGo('/연장 20:00~22:00');
  ok(await seen('연장 신청이 이미 있습니다(대기)'), '겹치는 연장은 접수하지 않음'); await shot('ot');
  await press('[data-act="chat-otcancel"]');
  ok((await chatText()).includes('취소함') && (await api('/ot-requests'))[0].status === '취소', '[신청 취소] → 서버도 취소');
  await clear(); await sayGo('/연장 20:00~22:00'); await seen('20:00~22:00');
  const o = (await api('/ot-requests')).find(r => r.status === '대기');
  await api(`/admin/ot-requests/${o.id}/approve`, 'POST', 'u_fm');
  ok(await seen('연장근무 승인', 15000), '승인하면 신청자의 my AI 에 알림');
  await clear(); await sayGo('/연장 12/3 13:00~15:00');
  ok(await seen('정규 근무시간(10:00~19:00)과 겹칩니다'), '근무시간 안 연장은 받되 주의를 보여 줌');

  // 3) 예비 응답(AI 없음)이 말한 대로 제안
  await clear(); await say('12월 8일 3시간 연장 신청, 사유는 배포 작업', 2500);
  c = await last();
  ok(c.includes('12/8(화) 19:00~22:00') && c.includes('사유: 배포 작업'), '제안 카드에 실제 신청될 날짜·시각·사유');
  await press('[data-act="chat-prop"][data-do="run"]');
  ok((await api('/ot-requests')).some(r => r.date === '2026-12-08' && r.to === '22:00' && r.reason === '배포 작업'), '[실행] → 12/8 로 신청');
  await clear(); await say('12/10 오후에 2시간만 보상휴가로 일찍 퇴근할게', 2500);
  ok((await last()).includes('보상휴가 2시간(일찍 퇴근)'), '보상휴가 2시간을 종일로 바꾸지 않음'); await shot('proposal');

  // 4) 지난 날짜 휴가
  await clear(); await sayGo('/연차 11/25', 2500);
  ok((await last()).includes('지난 날짜 휴가입니다') && (await api('/leaves')).some(l => l.date === '2026-11-25'), '/연차 11/25 → 내년이 아니라 올해, 지난 날짜 주의'); await shot('past');

  // 5) 경비
  await clear(); await say('/경비 11/24 커피 5,500', 2500);
  ok((await last()).includes('커피 5,500원'), '/경비 뒤에서는 "원" 없이도 담김');
  await press('[data-act="exp-ok"]');
  ok(await seen('체크한 건이 없습니다') && !(await api('/expenses')).months['2026-11'], '체크 0건은 확정하지 않음');
  await say('11/24 커피 5,500원', 2500);
  ok((await last()).includes('한 건 더 담기'), '같은 날 같은 금액 → 한 건 더 담을지 물음'); await shot('dup');
  await press('[data-act="exp-again"][data-do="add"]');
  ok((await api('/expenses')).items.filter(x => x.label === '커피').length === 2, '[한 건 더 담기] → 두 건');
  await clear(); await say('[Web발신]\n신한카드(1234)승인취소 김*연\n5,500원 일시불\n11/24 13:30\n커피', 2500);
  ok(await seen('승인취소 문자라 경비에 담지 않았습니다') && (await api('/expenses')).items.length === 2, '승인취소 문자는 담지 않고 [빼기] 안내'); await shot('cancel');
  await press('[data-act="exp-del"]');
  ok((await api('/expenses')).items.length === 1 && (await last()).includes('총 1건'), '[빼기] → 서버와 목록에서 빠짐');

  // 6) PJT 수행·조회, 잔여, 휴일, 퇴근 정정, 퇴근 반복
  const text = () => chatText();
  await clear(); await say('PJT에 할일 등록해줘 로그 정리 ~12/10', 2500);
  c = await text(); ok(c.includes('할일은 프로젝트 방에서 등록합니다') && c.includes('방 열기') && !c.includes('PJT 신규 등록'), 'PJT 할일 등록 → 신규 등록이 아니라 방으로 안내');
  await clear(); await say('PJT 발주 올려줘', 2500); ok((await text()).includes('발주는 프로젝트 방에서 올립니다'), 'PJT 발주 → 방으로 안내');
  await clear(); await say('PJT 예산 소진 현황 알려줘', 3000); ok((await text()).includes('예산 소진 62%'), 'PJT 예산 질문 → 현황');
  await clear(); await say('PJT 등록하고 싶어', 2000); ok((await text()).includes('PJT 신규 등록'), 'PJT 등록 → 그대로 신규 등록');
  await clear(); await say('연차 얼마나 남았어?', 2500); ok(/연차는 16일, 보상휴가는 10시간/.test(await text()), '잔여 질문 → 숫자로 답');
  await clear(); await say('내일 연차 쓸게', 2500); c = await text(); ok(c.includes('휴일(주말·공휴일)이라') && !(await ev(`!!document.querySelector('#m-chat [data-act="chat-prop"]')`)), '휴일 연차 → [실행] 없이 안내');
  await clear(); await say('12/9부터 12/10까지 보상휴가 쓸게', 2500); c = await last();
  ok(c.includes('신청 불가') && !(await ev(`!!document.querySelector('#m-chat [data-act="chat-prop"]')`)), '신청할 수 없는 제안(잔여 부족)에는 [실행] 없음'); await shot('blocked');
  await say('실행', 1500); ok((await text()).includes('이 내용으로는 신청할 수 없습니다'), '"실행"이라고 말해도 신청하지 않음');
  await clear(); await say('어제 퇴근 못 찍었어', 2500); c = await text(); ok(c.includes('정정할 지난 퇴근이 없습니다') && !c.includes('[실행]'), '퇴근 정정 안내에 [실행] 문구 없음');
  await clear(); await say('/퇴근', 2500); ok((await text()).includes('출근 기록이 없어 퇴근을 기록할 수 없습니다') && !(await ev(`!!document.querySelector('#m-chat [data-act="chat-ask"]')`)), '출근 전 /퇴근 → 묻지 않고 바로 안내');
  await clear(); await say('/출근', 2500); await press('[data-act="chat-ask"][data-do="yes"]'); await say('/퇴근', 2500); await press('[data-act="chat-ask"][data-do="yes"]');
  await clear(); await say('/퇴근', 2500); ok(/오늘 09:00에 이미 퇴근했습니다/.test(await text()), '퇴근 뒤 다시 /퇴근 → 이미 퇴근했다고 바로 안내');
  ok(!errors.length, '화면 예외 없음 ' + errors.join(' | '));
  console.log(`\n점검 ${n}건`);
} finally { ws.close(); proc.kill(); }
