// 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+): 상단 탭 구조 · my AI 명령 흐름 · PJT 탭 · 설정>관리.
// 사용: 새(시드 상태의) 서버를 띄운 뒤  node tests/e2e_browser.mjs http://localhost:8000/ [스크린샷폴더]
//   - 서버는 반드시 초기 데이터여야 한다:  .\scripts\dev.ps1 -Reset   (또는 DATA_FILE 을 임시 경로로 지정)
//   - 브라우저 경로: EDGE_PATH 환경변수(기본 Windows Edge). Chrome 이면 chrome.exe 경로를 지정
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9335', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9335/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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
const type = async (v) => { await ev(`(()=>{const e=document.getElementById('inp'); e.focus(); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true}));})()`); };
const go = async () => { await type('네'); await enter(); await sleep(300); };   // v5.2 저장 슬래시는 제안 카드 → '네'
const enter = async () => { await ev(`document.getElementById('inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(900); };
// 탭에는 긴 이름(.t-long)과 휴대폰용 짧은 이름(.t-short)이 함께 들어 있어 긴 이름만 읽는다
const tabs = () => ev(`[...document.querySelectorAll('#nav .tab')].map(b=>(b.querySelector('.t-long')?.textContent || b.textContent).trim())`);
// 채팅 헤더 버튼은 글자 뒤에 아이콘이 붙으므로 이름표(aria-label)로 찾는다
const headBtn = label => `[...document.querySelectorAll('.m-head .btn')].find(b=>(b.getAttribute('aria-label')||'').startsWith(${JSON.stringify(label)}))`;
const GREET = '좋은 하루 시작하세요';   // 오늘 안내 카드(인사말)
async function shot(name, w) {
  if (!SHOTS) return;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 600 });
  await sleep(300);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(SHOTS, `${name}-${w}.png`), Buffer.from(r.result.data, 'base64'));
}
let n = 0; const ok = (c, m) => { n++; console.log(c ? 'ok  :' : 'FAIL:', m); if (!c) process.exitCode = 1; };

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await ev('localStorage.clear()'); await send('Page.navigate', { url: URL_ + '?sim=1' }); await sleep(1500);   // 개발용 시연 위치 켜기(PC 브라우저라 실제 GPS 근태는 막힘)

// --- 직원: 새 상단 구조 ---
await click('[data-act="login"][data-uid="u_me"]');
let t = await text();
ok(JSON.stringify(await tabs()) === JSON.stringify(['my AI', '캘린더근태', 'PJT수행', 'PJT등록', 'PJT완료', '설정']), '상단 탭: my AI · 캘린더근태 · PJT수행 · PJT등록 · PJT완료 · 설정 (숫자 없음)');
ok(await ev(`document.querySelector('#nav .tab.on .t-long').textContent.trim()`) === 'my AI', '로그인 후 기본 화면은 my AI');
const head = await ev(`document.querySelector('.m-head').innerText`);
ok(!head.includes('하루 100회') && !head.includes('이 브라우저에 저장') && !head.includes('Claude Haiku') && head.includes('my AI') && head.includes('과거 대화') && head.includes('대화 지우기'), '채팅 헤더: 안내 문구 제거, [과거 대화] 버튼이 [대화 지우기] 앞에 있음');
ok(await ev(`(()=>{const b=[...document.querySelectorAll('.m-head .btn')].map(x=>x.getAttribute('aria-label')||''); return b.indexOf(b.find(x=>x.startsWith('과거 대화'))) === b.indexOf('대화 지우기') - 1;})()`), '[과거 대화] 가 [대화 지우기] 바로 앞');
ok(t.includes(GREET) && t.includes('개인 채널') && t.includes('오늘 근태') && !/[\u2460-\u2473]/.test(t), 'my AI: 채널·대화·우측 패널 구성, 원문자 번호 없음');
ok(!(await tabs()).includes('관리'), '직원에게 관리 탭 없음');
await shot('01-my', 1280);

// --- 명령 흐름 ---
await type('/');
ok((await ev(`document.getElementById('m-pop').style.display`)) === 'block' && (await ev(`document.querySelectorAll('#m-pop button').length`)) >= 10, '"/" 입력 시 명령어 자동완성 목록');
await type('/출'); ok((await ev(`document.querySelectorAll('#m-pop button').length`)) === 1, '"/출" 입력 시 /출근만 표시');
await ev(`document.getElementById('inp').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}))`); await sleep(600);
ok((await ev(`document.getElementById('inp').value`)) === '/출근 ', 'Tab 으로 자동완성');
await enter();
t = await text();
ok(t.includes('GPS 근태 · 출근') && await ev(`document.getElementById('inp').value`) === '', 'Enter 로 전송 → 위치 카드, 입력창 비움');
ok(t.includes('김서연 차장님은 시차직입니다') && t.includes('[현재위치(본사) · GPS 기반 확인] 출근하시겠습니까?'), '질문 카드: "○○○ 차장님은 시차직입니다. [현재위치(본사) · GPS 기반 확인] 출근하시겠습니까?" (등록 사업장 이름으로 치환)');
ok(await ev(`!!document.querySelector('[data-act="chat-ask"][data-do="yes"]') && !!document.querySelector('[data-act="chat-ask"][data-do="no"]')`), '(예) / (아니오) 버튼');
await click('[data-act="chat-ask"][data-do="yes"]');
t = await text();
ok(t.includes('09:00 김서연 차장님 [본사]로 출근하셨습니다.') && await ev(`!!document.querySelector('.m-right')`), '(예) → "09:00 김서연 차장님 [본사]로 출근하셨습니다."');
ok((await ev(`document.querySelector('.m-right').innerText`)).includes('09:00'), '우측 패널 출근 시각 갱신(서버 시각 09:00)');
// 같은 출근 반복 → 서버 오류 메시지
await type('/출근'); await enter();
t = await text(); ok(t.includes('09:00에 출근한 상태입니다. 먼저 퇴근해 주세요.'), '중복 출근은 묻지 않고 이미 출근한 상태임을 안내');
// 반경 밖 → 직출근 제안
await click('[data-act="chat-clear"]');
ok(await ev(`!!document.querySelector('.dlg')`), '대화 지우기는 디자인 확인창을 거침');
await click('.dlg [data-dlg="yes"]');
ok(!(await text()).includes('출근한 상태입니다') && (await text()).includes(GREET), '확인 후 인사말(오늘 안내)만 남음');
await type('/퇴근'); await enter();
await ev(`(()=>{const s=document.querySelector('[data-pos-msg]'); s.value='bs'; s.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(600);
t = await text(); ok(t.includes('GPS 근태 · 직퇴근') && t.includes('등록되지 않은 위치') && t.includes('반경 300m 밖입니다') && t.includes('직퇴근으로 기록하시겠습니까?'), '반경 밖 퇴근 → 위치 카드가 직퇴근 질문으로 바뀜(미등록 위치)');
await click('[data-act="chat-ask"][data-do="yes"]');
t = await text(); ok(t.includes('직퇴근하셨습니다') && t.includes('관리자 확인 대기') && t.includes('오늘 근태 요약'), '직퇴근 기록 → 확인대기 안내 + 오늘 근태 요약 카드');
// 연차·반차·연장
await type('/연차 12/24'); await enter();
t = await text(); ok(t.includes('my AI 제안') && t.includes('12/24(목) 연차 1일 신청') && !(await ev(`document.querySelector('.m-right').innerText`)).includes('12/24(목) 연차'), '/연차 12/24 → 저장 전 제안 카드');
await go();
t = await text(); ok(t.includes('휴가 신청') && t.includes('연차') && t.includes('12/24(목)') && t.includes('승인 대기'), '/연차 12/24 → 휴가 신청(승인 대기) 카드');
await type('/오전반차 12/28 보상'); await enter();
ok((await text()).includes('12/28(월) 보상휴가 오전반차 0.5일 신청'), '반차 제안 제목은 0.5일');
await go();
t = await text(); ok(t.includes('12/28(월) 보상휴가 오전반차 (4시간)'), '/오전반차 12/28 보상 → 보상휴가 오전반차');
await type('/반차 12/30'); await enter();
ok((await text()).includes('반차는 오전·오후를 알려 주세요'), '/반차 는 오전·오후를 묻는다');
await type('/연차 보상'); await enter();
ok((await text()).includes('언제 쓰실지 날짜를 알려 주세요'), '/연차 날짜 없음 → 내일로 추측하지 않고 날짜를 묻는다');
await type('/연차 내일'); await enter();                  // 2026-11-28 은 토요일
ok((await text()).includes('⚠ 휴일(주말·공휴일)에는 휴가를 등록할 수 없습니다'), '주말에는 휴가 등록 불가(서버 안내)');
await type('/연차 12/24'); await enter();
ok((await text()).includes('이미 휴가가 등록되어 있습니다'), '같은 날 중복 휴가는 서버 메시지 안내');
await type('/연장 2'); await enter(); await go();
t = await text(); ok(t.includes('연장근무 신청') && t.includes('19:00~21:00') && t.includes('승인 대기'), '/연장 2 → 퇴근 시각(19:00)부터 2시간 신청');
await type('/연장 12/2 4시간'); await enter(); await go();
t = await text(); ok(t.includes('12/2(수) 19:00~23:00'), '/연장 12/2 4시간 → 날짜·시간을 구분해 해석(12/2 19:00~23:00)');
await type('/연장 11월29일 2시간'); await enter(); await go();
t = await text(); ok(t.includes('11/29(일) 19:00~21:00'), '/연장 11월29일 2시간 → 11/29 19:00~21:00 (예전에는 오늘 18:00~23:59 로 잘못 해석)');
await type('/연장 12/3 18:00~21:00'); await enter(); await go();
t = await text(); ok(t.includes('12/3(목) 18:00~21:00'), '/연장 12/3 18:00~21:00 → 시간 범위 그대로');
await type('/연장 12/4 2시간 야간 배포'); await enter();
t = await text(); ok(t.includes('사유: 야간 배포') && t.includes('사유 야간 배포'), "시간 뒤에 남은 글은 '사유' 없이도 사유(/연장 12/4 2시간 야간 배포)");
await click('[data-act="chat-prop"][data-do="cancel"]');
await type('/연장 밥'); await enter();
t = await text(); ok(t.includes("'밥' 은(는) 이해하지 못했습니다") && t.includes('사용법: /연장'), '시간이 없으면 추측하지 않고 사용법 안내');
ok((await ev(`document.querySelector('.m-right').innerText`)).includes('연장 19:00~21:00'), '우측 패널 신청 내역 갱신');
// 경비: 날짜 없는 한 줄은 담지 않고 형식을 안내(다음 말이 형식에 안 맞으면 대기는 풀린다)
await type('/경비 12500 식대'); await enter();
t = await text(); ok(t.includes('담을 경비를 보내 주세요') && !t.includes('경비에 담았습니다'), '/경비 날짜 없는 금액 → 담지 않고 형식 안내');
await type('안녕'); await enter();
t = await text();
ok(t.includes('my AI입니다') && (await ev(`!![...document.querySelectorAll('.chip')].find(c=>c.textContent==='일반 챗봇')`)), '자연어: Claude 키가 없으면 일반 챗봇이 답하고 [일반 챗봇] 표시');
ok((await ev(`document.querySelector('.m-right').innerText`)).includes('AI 미연결'), '우측 패널: my AI 사용량에 "AI 미연결" 표시');
await type('12/29 연차 쓸게'); await enter();
t = await text(); ok(t.includes('my AI 제안') && t.includes('/연차 2026-12-29') && t.includes('아직 실행되지 않았습니다'), '말로 요청 → 실행 전 제안 카드(날짜 계산)');
ok(!(await ev(`document.querySelector('.m-right').innerText`)).includes('12/29(화) 연차'), '제안만으로는 휴가가 등록되지 않음');
await click('[data-act="chat-prop"][data-do="run"]');
t = await text(); ok(t.includes('실행함') && t.includes('휴가 신청') && t.includes('12/29(화)') && (await ev(`document.querySelector('.m-right').innerText`)).includes('12/29(화) 연차'), '[실행] → 휴가 등록, 제안 카드는 실행함');
await type('12/30 반차 쓸게'); await enter();
ok((await text()).includes('오전반차인가요, 오후반차인가요?'), '말로 반차만 요청하면 일반 챗봇이 오전/오후를 되묻는다');
await type('12/30 오전반차 쓸게'); await enter();
ok((await text()).includes('/오전반차 2026-12-30'), '오전반차 제안 카드');
await click('[data-act="chat-prop"][data-do="cancel"]');
t = await text(); ok(t.includes('취소함') && !(await ev(`document.querySelector('.m-right').innerText`)).includes('12/30'), '[취소] → 아무것도 등록되지 않음');
await type('/없는명령'); await enter();
ok((await text()).includes("'/없는명령' 은(는) 없는 명령어입니다"), '없는 명령어 안내');
// 등록 거래처 안에서 출근 → 외근 안내
await type('/출근'); await enter();
await ev(`(()=>{const l=[...document.querySelectorAll('[data-pos-msg]')].at(-1); l.value='pg'; l.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(600);
t = await text(); ok(t.includes('[현재위치(대성건설 판교 현장) · GPS 기반 확인]') && t.includes('등록된 외근지입니다') && t.includes('GPS 근태 · 외근'), '거래처 안에서 출근 → 현재위치가 거래처 이름으로 치환 + 외근 질문');
await click('[data-act="chat-ask"][data-do="yes"]');
t = await text(); ok(t.includes('[대성건설 판교 현장]에서 외근 기록을 남겼습니다'), '외근 기록 → 등록 외근지(거래처)로 처리');
// (아니오) → 기록하지 않음
await type('/퇴근'); await enter();
ok((await text()).includes('다시 기록하지 않았습니다'), '이미 퇴근한 뒤 /퇴근 → 묻지 않고 바로 안내');
await type('/외근'); await enter();
await click('[data-act="chat-ask"][data-do="no"]');
t = await text(); ok(t.includes('취소했습니다. 기록하지 않았습니다.'), '(아니오) → 기록하지 않음');
// 새로고침해도 대화 유지
await send('Page.navigate', { url: URL_ }); await sleep(1800);
t = await text(); ok(t.includes('연장근무 신청') && t.includes('직퇴근하셨습니다'), '새로고침 후에도 대화 기록 유지(브라우저 저장)');
// ---- 과거 대화: 하루 단위 · 최근 10일 · 버튼으로 불러오기 ----
ok(await ev(`[...document.querySelectorAll('.m-head .btn')].find(b=>b.textContent.startsWith('과거 대화')).disabled`), '과거 대화가 없으면 [과거 대화] 버튼 비활성');
await ev(`(()=>{
  const k='wh_chat_u_me', cur=JSON.parse(localStorage.getItem(k)||'[]');
  const m=(i,d,who,text,extra)=>({id:'old'+i,t:d+'T10:00:00+09:00',who,kind:'text',text,...(extra||{})});
  const old=[m(1,'2026-11-10','me','ancient 오래된 대화'), m(2,'2026-11-25','me','old1 어제의 어제 질문'), m(3,'2026-11-25','bot','old1 답변',{src:'claude'}),
    m(4,'2026-11-26','me','old2 지난 질문'), {id:'old5',t:'2026-11-26T10:05:00+09:00',who:'bot',kind:'card',card:{type:'ask',cmd:'in',kind:'in',text:'과거 질문 카드',place:'본사',sim:null,state:''}}];
  localStorage.setItem(k, JSON.stringify([...old, ...cur]));
})()`);
await send('Page.navigate', { url: URL_ }); await sleep(1800);
t = await text();
ok(!t.includes('old1') && !t.includes('ancient'), '새로고침 직후에는 오늘 대화만 보임(과거는 숨김)');
ok(!(await ev(`localStorage.getItem('wh_chat_u_me')`)).includes('ancient'), '10일이 지난 대화(11/10)는 자동 삭제');
ok((await ev(`${headBtn('과거 대화')}.getAttribute('aria-label')`)) === '과거 대화 2일' && !(await ev(`${headBtn('과거 대화')}.disabled`)), '[과거 대화 2일] 버튼 활성(최근 10일 이내 2일치)');
await click('[data-act="chat-past"]');
t = await text();
ok(t.includes('old1 어제의 어제 질문') && t.includes('old2 지난 질문') && t.includes('11/25(수)') && t.includes('11/26(목)') && t.includes('old1 답변'), '버튼을 누르면 과거 대화가 날짜 구분과 함께 로딩');
ok(await ev(`!!document.querySelector('.past [inert]') && !!document.querySelector('.past [inert] [data-act="chat-ask"]')`),'과거 대화는 읽기 전용(inert): 지난 질문 카드 버튼은 눌러도 동작하지 않음');
ok(await ev(`(()=>{const o=document.querySelector('.past').getBoundingClientRect().top, n=[...document.querySelectorAll('.mrow')].filter(r=>!r.closest('.past'))[0].getBoundingClientRect().top; return o<n;})()`), '과거 대화는 오늘 대화 위에 표시');
ok((await ev(`${headBtn('과거 대화')}.getAttribute('aria-label')`)) === '과거 대화 접기','버튼이 [과거 대화 접기]로 바뀜');
await click('[data-act="chat-past"]');
ok(!(await text()).includes('old1 어제의 어제 질문'), '접으면 다시 오늘 대화만');
// 날짜가 바뀌면: 어제까지의 대화는 과거로, 화면은 새 인사말로 시작
await ev(`fetch(location.origin.replace('5500','8000')+'/dev/clock'.replace(/^/,''), {method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({now:'2026-11-28T09:30:00'})})`);
await sleep(400);
await send('Page.navigate', { url: URL_ }); await sleep(1800);
t = await text();
ok(t.includes(GREET) && !t.includes('연장근무 신청') && t.includes('2026-11-28'), '다음 날: 오늘 대화는 새 인사말로 시작(전날 대화는 숨김)');
ok((await ev(`${headBtn('과거 대화')}.getAttribute('aria-label')`)) === '과거 대화 3일', '[과거 대화 3일]: 11/25·11/26 + 전날(11/27) 대화');
await click('[data-act="chat-past"]');
t = await text();
ok(t.includes('연장근무 신청') && t.includes('직퇴근하셨습니다') && t.includes('old2 지난 질문') && t.includes('11/27(금)'), '[과거 대화]로 전날(11/27) 대화까지 최근 10일치 로딩');
await ev(`fetch(location.origin.replace('5500','8000')+'/dev/clock', {method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({now:'2026-11-27T09:00:00'})})`);
await sleep(400);
await send('Page.navigate', { url: URL_ }); await sleep(1800);

await shot('02-my-after', 1280);

// --- PJT 탭(상세 흐름은 e2e_pjt.mjs) ---
for (const [tab, word] of [['pjt', '통합 ERP 고도화'], ['reg', '프로젝트 등록과 예산 결의'], ['close', '프로젝트 완료 처리']]) {
  await click(`[data-act="page"][data-id="${tab}"]`);
  t = await text(); ok(t.includes(word) && !t.includes('들어올 기능'), `${tab} 탭: 실제 화면(${word})`);
}
await shot('03-pjt', 1280);
// --- 캘린더근태 ---
await click('[data-act="page"][data-id="att"]');
await click('[data-act="att-sec"][data-id="att"]');   // v5.6g 업무 안의 탭: 근태 요약은 [근태], 캘린더는 [일정투두]
t = await text(); await click('[data-act="att-sec"][data-id="cal"]'); t += await text();
ok(await ev(`[...document.querySelectorAll('.att-tabs .tab')].map(b=>b.textContent).join('|')`) === '일정투두|근태|경비', 'PC 업무 탭 안의 탭: 일정투두 · 근태 · 경비');
ok(t.includes('내 근태와 일정') && t.includes('캘린더') && t.includes('캘린더 서버 저장') &&t.includes('주간 근무시간') && t.includes('초과근무 신청·승인') && t.includes('연차 · 보상휴가 사용 내역') && !(await ev(`!!document.querySelector('[data-act="punch"]')`)), '캘린더근태 탭(간단): 캘린더·투두·주간 근무시간·초과근무(월)·휴가 사용 내역(분기), 출근 버튼 없음(모바일 my AI 에서)');
// 캘린더 1달/2주
ok((await ev(`document.getElementById('cal-title').textContent`)) === '2026년 11월' && (await ev(`document.querySelectorAll('.cal-g .cal-c').length`)) === 35 && await ev(`!!document.querySelector('.cal-c.today[data-d="2026-11-27"]')`), '캘린더 1달 보기: 2026년 11월(필요한 주만, 5주 35칸), 오늘(11/27) 표시');
await click('[data-act="cal-view"][data-v="2w"]');
ok((await ev(`document.querySelectorAll('.cal-g .cal-c').length`)) === 14 && (await ev(`document.querySelector('.cal-g .cal-c').dataset.d`)) === '2026-11-22' && (await ev(`document.getElementById('cal-title').textContent`)).includes('11/22'), '2주 보기: 선택한 날이 속한 주(11/22 일)부터 14칸');
await click('[data-act="cal-nav"][data-d="1"]');
ok((await ev(`document.querySelector('.cal-g .cal-c').dataset.d`)) === '2026-12-06', '2주 보기 [›] → 2주 뒤(12/6 일)부터');
await click('[data-act="cal-today"]'); await click('[data-act="cal-view"][data-v="month"]');
// 일정 기록
await click('[data-act="cal-sel"][data-d="2026-11-30"]');
await click('[data-act="ev-open"]');      // 일정 추가 창(선택한 날짜로 열림)
await ev(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('change',{bubbles:true}));}; set('cf-title','고객사 미팅'); set('cf-s-h','14'); set('cf-s-m','30'); set('cf-e-h','15'); set('cf-e-m','30');})()`);
await click('[data-act="ev-save"]');
ok(await ev(`document.querySelector('.cal-c[data-d="2026-11-30"]').textContent.includes('14:30 고객사 미팅')`) && (await text()).includes('11/30(월) 일정'), '일정 기록: 날짜 선택 → 제목·시간 입력 → 달력 칸에 표시');
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await click('[data-act="page"][data-id="att"]');
ok(await ev(`document.querySelector('.cal-c[data-d="2026-11-30"]').textContent.includes('고객사 미팅')`), '일정은 새로고침 후에도 유지(서버 저장)');
// 투두: 지시받은 투두 / 내가 기록하는 투두 — 완료하면 [진행]에서 빠지고 [완료] 탭에 모인다
ok((await text()).includes('지시받은 투두') && (await text()).includes('내가 기록하는 투두') && (await text()).includes('(오지원 과장)') &&!(await ev(`!!document.querySelector('#td-assigned [data-act="todo-del"]')`)), '투두 2분할: 지시받은 투두(지시자 표시, 삭제 불가) / 내가 기록하는 투두');
await ev(`document.getElementById('td-n').value='보고서 제출'`); await click('[data-act="todo-add"]');
ok(await ev(`document.getElementById('td-mine').textContent.includes('보고서 제출') && !document.getElementById('td-assigned').textContent.includes('보고서 제출')`) && (await ev(`document.getElementById('td-mine-h').textContent`)).includes('1개 남음'), '내 투두 추가(내가 기록하는 목록에만 들어감)');
await click('#td-assigned [data-act="todo-toggle"]');
ok((await ev(`document.getElementById('td-assigned-h').textContent`)).includes('1개 남음'), '지시받은 투두 완료 체크 → [진행]에서 빠짐(1개 남음)');
await click('#td-mine [data-act="todo-toggle"]');
ok((await ev(`document.getElementById('td-mine-h').textContent`)).includes('0개 남음') && !(await ev(`document.getElementById('td-mine').textContent`)).includes('보고서 제출'), '내 투두 완료 체크 → [진행]에서 빠짐');
await click('[data-act="todo-tab"][data-v="done"]');
ok((await ev(`document.getElementById('td-assigned-h').textContent`)).includes('1개') && (await ev(`document.getElementById('td-mine').textContent`)).includes('보고서 제출') && !(await ev(`!!document.querySelector('#td-assigned [data-act="todo-del"]')`)), '[완료] 탭: 완료한 지시 투두(삭제 불가)·내 투두가 모임');
await click('#td-mine [data-act="todo-del"]');
ok(!(await text()).includes('보고서 제출'), '내 투두 삭제');
await click('[data-act="todo-tab"][data-v="open"]');
await click('[data-act="cal-sel"][data-d="2026-11-30"]'); await click('[data-act="ev-del"]');
ok(!(await text()).includes('고객사 미팅'), '일정 삭제');
// 초과근무(월 기준)
await click('[data-act="att-sec"][data-id="att"]');
await ev(`(()=>{document.getElementById('ot-d').value='2026-12-04'; document.getElementById('ot-r').value='배포 지원';})()`);
await click('[data-act="ot-add"]');
t = await text();
ok(t.includes('12월 2026') && t.includes('12/4(금)') && t.includes('배포 지원') && t.includes('대기 3'), '초과근무 신청 → 해당 월(12월) 목록에 [대기]로 표시, 월 기준 건수');
await click('[data-act="otm"][data-d="-1"]');
ok((await text()).includes('11월 2026') && !(await text()).includes('배포 지원'), '초과근무 월 이동: 11월에는 12월 신청이 보이지 않음');
// 연차·보상휴가 사용 내역: 분기 페이지네이션
ok((await ev(`document.getElementById('lv-q').textContent`)) === '2026년 4분기', '사용 내역: 현재 분기(2026년 4분기)');
ok(await ev(`[...document.querySelectorAll('#lv-h option')].map(o=>o.textContent).join('|')`) === '종일(8h)|오전반차(4h)|오후반차(4h)|시간 단위(보상휴가)', '휴가 등록: 종일·오전반차·오후반차·시간 단위 선택');
await ev(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v;}; set('lv-d','2026-12-10'); set('lv-k','연차'); set('lv-h','am');})()`);
await click('[data-act="leave-add"]');
t = await text(); ok(t.includes('12/10(목)') && t.includes('연차 오전반차') && t.includes('승인'), '오전반차 등록 → 분기 사용 내역에 "연차 오전반차 · 승인"');
await ev(`(()=>{document.getElementById('lv-d').value='2026-12-10'; document.getElementById('lv-h').value='am';})()`);
await click('[data-act="leave-add"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('12/10(목)에 이미 휴가가 등록되어 있습니다'), '같은 날 오전 중복은 거절');
await ev(`(()=>{document.getElementById('lv-d').value='2026-12-12'; document.getElementById('lv-h').value='full';})()`);
await click('[data-act="leave-add"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('휴일'), '토요일 휴가는 거절');
await click('[data-act="lvq"][data-d="1"]');
t = await text(); ok((await ev(`document.getElementById('lv-q').textContent`)) === '2027년 1분기' && t.includes('이 분기 사용 내역이 없습니다') && !t.includes('12/10(목)'), '다음 분기 → 2027년 1분기(해당 분기 내역만 표시)');
await click('[data-act="lvq"][data-d="-1"]'); await click('[data-act="lvq"][data-d="-1"]');
ok((await ev(`document.getElementById('lv-q').textContent`)) === '2026년 3분기', '이전 분기 이동');
await ev(`document.querySelector('details.mt summary').click()`); await sleep(200);
t = await text(); ok(t.includes('연차(입사 4주년)') && t.includes('부여일'), '부여·적립·소멸 내역(접어 둠, 펼치면 연차 입사 4주년 부여 내역)');
await shot('04-att', 1280);
// --- 설정 ---
await click('[data-act="page"][data-id="set"]');
t = await text(); ok(t.includes('내 계정') && t.includes('MCP 연결') && !t.includes('관리자 페이지') && !(await ev(`!![...document.querySelectorAll('.tab')].find(b=>b.textContent.trim()==='관리')`)), '직원 설정: 내 계정 · AI·MCP 연결(관리 없음)');
await click('[data-act="set-sub"][data-id="mcp"]'); await clickIf('[data-act="conn-tab"][data-id="mcp"]');
t = await text(); ok(t.includes('hr-mcp') && t.includes('approval-mcp') && t.includes('예정'), '설정 > MCP 연결: 예정 목록');
await shot('05-set-mcp', 1280);
// 모바일 my AI
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
await click('[data-act="page"][data-id="my"]'); await sleep(500);
ok(await ev(`getComputedStyle(document.querySelector('.m-left')).display`) === 'none', '모바일: 좌측 채널은 숨김');
await shot('06-my-mobile', 390);
await click('[data-act="chat-drawer"][data-side="left"]');
ok(await ev(`getComputedStyle(document.querySelector('.m-left')).display`) === 'flex', '모바일: ≡ 로 채널 서랍 열림');
await shot('07-my-mobile-drawer', 390);
await click('[data-act="chat-close"]');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

// --- 관리자: 설정 > 관리 ---
await click('[data-act="logout"]'); await click('[data-act="login"][data-uid="u_fm"]');
ok(await ev(`!!document.querySelector('#nav .badge')`), '관리자: 설정 탭에 대기 건수 배지');
await click('[data-act="page"][data-id="set"]');
t = await text(); ok(t.includes('가입 신청') && t.includes('로그·모니터링') && t.includes('직원·인사정보') && !/관리자 페이지/.test(t), '관리자: 설정 > 관리(기존 관리 화면 포함, 숫자 없음)');
await admTab('chk');
t = await text(); ok(t.includes('근태 기록') && t.includes('초과근무 신청') && t.includes('김서연') && t.includes('11/23(월) ~ 11/29(일)'), '설정 > 관리 > 근태 확인: 이번 주 기록(my AI 기록 포함), 초과근무 신청 분리');
ok(await ev(`(()=>{const ts=[...document.querySelectorAll('.dtbl tbody tr td:first-child')].map(td=>td.textContent); return ts.length>1 && ts.every((x,i)=>i===0||x<=ts[i-1]);})()`), '근태 기록: 최신순 정렬');
await click('[data-act="chk-filter"][data-v="flag"]');
ok(await ev(`[...document.querySelectorAll('.dtbl tbody tr')].every(tr=>tr.classList.contains('flagrow'))`) && (await text()).includes('이상 없음'), 'GPS 의심(미검토) 필터: 의심 기록만, [이상 없음]/[반려]');
await click('[data-act="chk-filter"][data-v="wait"]');
ok(await ev(`[...document.querySelectorAll('.dtbl tbody tr')].every(tr=>tr.textContent.includes('확인대기'))`), '확인 대기 필터: 직출·직퇴 확인 대기만');
await click('[data-act="chk-filter"][data-v="all"]');
await click('[data-act="chk-unit"][data-v="month"]');
ok((await ev(`document.getElementById('chk-range').textContent`)) === '2026년 11월' && (await ev(`document.querySelectorAll('.dtbl tbody tr').length`)) <= 20, '이번 달 보기 + 20건 단위 페이지');
await click('[data-act="chk-move"][data-d="-1"]');
ok((await ev(`document.getElementById('chk-range').textContent`)) === '2026년 10월', '기간 이동(‹): 지난달');
await click('[data-act="chk-unit"][data-v="week"]');
await click('[data-act="chk-sub"][data-v="ot"]');
t = await text(); ok(t.includes('2026년 11월') && t.includes('대기') && t.includes('박지훈') && (await ev(`!!document.querySelector('[data-act="ot-ok"]')`)), '초과근무 신청 탭: 월 기준·상태별(대기·승인·반려), 승인/반려 버튼');
await click('[data-act="chk-sub"][data-v="rec"]');
await shot('08-set-admin', 1280);
await admTab('rule');
await ev(`(()=>{const e=document.getElementById('ru-thr'); e.value='41'; e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
ok(await ev(`document.querySelector('[data-act="rules-save"]').disabled === true && document.getElementById('ru-thr').disabled === true`), '관리자에게 규칙 입력·저장은 비활성(소유자 전용)');
const direct = await ev(`fetch(location.origin.replace('5500','8000')+'/admin/rules',{method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')},body:JSON.stringify({thr:41})}).then(r=>r.status).catch(()=>-1)`);
ok(direct === 403 || direct === -1, '관리자가 규칙 API 를 직접 호출해도 서버가 403 으로 차단(' + direct + ')');
// 새로고침 후 마지막 탭 복원
await send('Page.navigate', { url: URL_ }); await sleep(1800);
ok(await ev(`document.querySelector('#nav .tab.on').textContent.trim().startsWith('설정')`), '새로고침 후 마지막 탭(설정) 복원');

// ---- 설정 > 관리 > 사업장·거래처(지도) / 조직 ----
await click('[data-act="logout"]'); await click('[data-act="login"][data-uid="u_owner"]');
await click('[data-act="page"][data-id="set"]');
await admTab('place');
t = await text();
ok(t.includes('사업장 (출근·퇴근 반경)') && t.includes('거래처 (외근지)') && t.includes('대성건설 판교 현장') && t.includes('한빛유통 본사'), '사업장·거래처 탭: 목록(시드 거래처 2곳)');
// 검증: 이름 없이 적용 → 오류, Escape 로 닫기
await click('[data-act="site-add"]');
await sleep(1200);
ok(await ev(`!!document.querySelector('.mp') && !!document.querySelector('.mp .leaflet-container')`), '사업장 추가: 지도 선택창이 열리고 Leaflet 지도가 그려짐');
ok(!(await ev(`document.body.classList.contains('busy')`)), '지도 선택창이 열려 있는 동안 진행 표시줄은 꺼져 있음');
await ev(`document.querySelector('[data-mp="ok"]').click()`); await sleep(300);
ok((await ev(`document.getElementById('mp-err').textContent`)).includes('입력하세요'), '이름 없이 적용하면 오류 표시');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(400);
ok(await ev(`!document.querySelector('.mp')`), 'Esc 로 선택창 닫힘');
// 지도 직접 클릭으로 위치 선택 + 반경 조절 + 저장
await click('[data-act="site-add"]'); await sleep(1200);
const rect = await ev(`(()=>{const r=document.getElementById('mp-map').getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2};})()`);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
await sleep(500);
const la = await ev(`document.getElementById('mp-lat').value`), ln = await ev(`document.getElementById('mp-lng').value`);
ok(la !== '' && ln !== '' && Math.abs(+la - 37.5665) < 0.5, `지도를 클릭하면 위도·경도가 채워짐 (${la}, ${ln})`);
await ev(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));};
  set('mp-name','강남 오피스'); set('mp-lat','37.4979'); set('mp-lng','127.0276'); set('mp-rn','150'); set('mp-addr','서울 강남구 테헤란로');})()`);
ok(await ev(`document.getElementById('mp-rv').textContent`) === '150' && await ev(`document.getElementById('mp-r').value`) === '150', '반경 직접 입력이 슬라이더·표시와 동기화');
await ev(`document.querySelector('[data-mp="ok"]').click()`); await sleep(900);
t = await text();
ok(t.includes('강남 오피스') && t.includes('150m') && t.includes('서울 강남구 테헤란로') && t.includes('37.49790, 127.02760'), '지도에서 정한 사업장(좌표·반경·주소)이 저장되어 목록에 표시');
// 수정: 기존 값으로 열림
await ev(`[...document.querySelectorAll('[data-act="site-edit"]')].at(-1).click()`); await sleep(1000);
ok(await ev(`document.getElementById('mp-name').value`) === '강남 오피스' && await ev(`document.getElementById('mp-rn').value`) === '150' && await ev(`document.getElementById('mp-lat').value`) === '37.4979', '수정 시 기존 값(이름·좌표·반경)이 채워진 선택창');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(300);
// 거래처 추가
await click('[data-act="client-add"]'); await sleep(1000);
await ev(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));};
  set('mp-name','삼진테크'); set('mp-lat','37.4813'); set('mp-lng','126.8827'); set('mp-rn','250');})()`);
await ev(`document.querySelector('[data-mp="ok"]').click()`); await sleep(900);
t = await text(); ok(t.includes('삼진테크') && t.includes('250m'), '거래처 추가(지도 선택) → 목록 표시');
await click('[data-act="client-toggle"][data-on="0"]');
ok((await text()).includes('사용 안 함'), '거래처 사용 중지');
// 조직: 본부-팀-파트 / 본부-팀 / 본부-파트 / 본부
await admTab('org');
t = await text();
const card = n => `[...document.querySelectorAll('.oc-card')].find(c=>c.querySelector('.oc-name').textContent==='${n}')`;
const orgNames = () => ev(`[...document.querySelectorAll('.oc-card .oc-name')].map(i=>i.textContent)`);
ok(t.includes('조직도') && t.includes('본부 › 파트') && (await orgNames()).includes('인프라파트') && (await orgNames()).includes('백엔드파트'), '조직 탭: 조직도 + 설명, 본부 직속 파트·팀 안의 파트 표시');
ok(await ev(`!!document.querySelector('.oc-execs') && document.querySelector('.oc-execs').textContent.includes('한대표') && !!document.querySelector('.oc-stem') && document.querySelectorAll('.oc-card.root').length === 2`), '조직도: 맨 위 경영진(소유자), 본부 카드 2개(가로 배치, 연결선)');
ok(await ev(`(()=>{const a=document.querySelectorAll('.oc-card.root'); const r=[...a].map(x=>x.getBoundingClientRect()); const t=${card('개발1팀')}.getBoundingClientRect(); const c=${card('경영지원본부')}; return Math.abs(r[0].top-r[1].top)<2 && r[1].left>r[0].left && t.top>r[0].bottom;})()`), '본부 카드는 한 줄로 나란히, 팀·파트 카드는 그 본부 아래에 쌓임');
t = await text(); ok(await ev(`(()=>{const k=document.querySelector('.oc-card.root .oc-kpi'); return !!k && ['인원','출근','기록 없음'].every(x=>k.textContent.includes(x)) && document.querySelectorAll('.oc-pct').length >= 5 && !!document.querySelector('.oc-kpis');})()`) && t.includes('전체 인원') && t.includes('조직장 미지정'), '조직도: 상단 요약 지표, 본부 카드 인원·출근·기록 없음 3칸, 카드별 출근 % 막대');
ok(await ev(`${card('백엔드파트')}.querySelector('.oc-rg.own').textContent === '시차 근무' && ${card('개발본부')}.querySelector('.oc-rg.own').textContent === '일반 근무' && ${card('개발1팀')}.querySelector('.oc-rg.inh').textContent.includes('일반 근무') && ${card('프론트파트')}.querySelector('.oc-rg.own').textContent === '자율 근무'`), '조직 카드 뱃지: 설정된 근무제도(시차·일반·자율)는 진한 뱃지, 상위에서 물려받으면 연한 "일반 근무 · 상위" 뱃지');
ok(await ev(`${card('개발1팀')}.querySelector('.oc-sub').textContent.includes('백엔드파트')`), '팀 카드 안에 하위 파트 카드(개발본부 › 개발1팀 › 백엔드파트)');
// 접기: 팀을 접으면 하위 파트·직원이 숨고, 본부를 접으면 예하 조직 전체가 숨는다
await ev(`${card('개발1팀')}.querySelector('.oc-fold').click()`); await sleep(300);
ok(!(await orgNames()).includes('백엔드파트') && !(await orgNames()).includes('프론트파트') && (await orgNames()).includes('개발1팀') && await ev(`${card('개발1팀')}.textContent.includes('파트 2개 접힘')`), '팀 접기 → 팀 정보만 남고 하위 파트(백엔드·프론트) 숨김');
await ev(`${card('개발1팀')}.querySelector('.oc-fold').click()`); await sleep(300);
ok((await orgNames()).includes('백엔드파트'), '팀 펼치기 → 하위 파트 다시 표시');
await ev(`${card('개발본부')}.querySelector('.oc-fold').click()`); await sleep(300);
ok(!(await orgNames()).some(n => ['개발1팀', '개발2팀', '인프라파트', '백엔드파트', '프론트파트'].includes(n)) && (await orgNames()).includes('경영지원본부') && (await orgNames()).includes('재무팀'), '본부 접기 → 예하 팀·파트 전부 숨김(다른 본부는 그대로)');
await ev(`${card('개발본부')}.querySelector('.oc-fold').click()`); await sleep(300);
await click('[data-act="oc-fold-all"][data-v="1"]');
ok((await orgNames()).every(n => ['개발본부', '경영지원본부'].includes(n)), '[모두 접기] → 본부만 남음');
await click('[data-act="oc-fold-all"][data-v="0"]');
ok((await orgNames()).includes('백엔드파트') && (await orgNames()).includes('재무팀'), '[모두 펼치기] → 전체 표시');
await ev(`${card('개발1팀')}.querySelector('.oc-exp').click()`); await sleep(300);
ok(await ev(`${card('개발1팀')}.textContent.includes('박지훈')`), '카드의 ▼ 를 누르면 소속 직원 목록 펼침');
// 조직장 지정(슬라이드 모달)
await ev(`${card('개발1팀')}.click()`); await sleep(400);
ok(await ev(`!!document.querySelector('.sheet[role="dialog"]') && document.querySelector('.sheet-head').textContent.includes('개발1팀 수정') && document.querySelector('.sheet').textContent.includes('팀장')`), '카드를 누르면 오른쪽 슬라이드 모달(이름·상위·팀장·근로제도·초과 처리)');
await ev(`(()=>{const h=document.getElementById('oc-head'); h.value='u_jh'; h.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await click('[data-act="oc-save"]');
ok(await ev(`${card('개발1팀')}.textContent.includes('박지훈') && ${card('개발1팀')}.textContent.includes('팀장')`) && !(await ev(`!!document.querySelector('.sheet')`)), '팀장 지정 → 카드에 "박지훈 [팀장]" 표시, 모달 닫힘');
// 조직 추가
await click('[data-act="oc-new"]');
await ev(`(()=>{const k=document.getElementById('oc-kind'); k.value='팀'; k.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(300);
const teamParents = await ev(`[...document.querySelectorAll('[data-act="oc-pick"][data-f="parent"]')].map(o=>o.textContent)`);
ok(teamParents.some(x => x.includes('개발본부 (본부)')) && !teamParents.some(x => x.includes('백엔드파트')), '팀의 상위 후보는 본부만 표시');
await ev(`(()=>{const k=document.getElementById('oc-kind'); k.value='파트'; k.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(300);
await ev(`(()=>{const n=document.getElementById('oc-name'); n.value='QA파트'; n.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await click('[data-act="oc-pick"][data-f="parent"][data-v="o6"]');
ok(await ev(`document.querySelector('[data-act="oc-pick"][data-f="parent"][data-v="o6"]').getAttribute('aria-checked') === 'true' && document.querySelectorAll('[data-act="oc-pick"][data-f="parent"][aria-checked="true"]').length === 1`), '상위 조직·근로제도·초과 처리는 탭 버튼: 누르면 선택되어 강조');
await click('[data-act="oc-pick"][data-f="regime"][data-v="R2"]');
ok(await ev(`document.querySelector('[data-act="oc-pick"][data-f="regime"][data-v="R2"]').classList.contains('btn-p') && document.querySelector('[data-act="oc-pick"][data-f="regime"][data-v=""]').getAttribute('aria-checked') === 'false'`), '근로제도 탭 버튼 선택(시차 근무), 기존 선택 해제');
await click('[data-act="oc-save"]');
ok((await orgNames()).includes('QA파트') && await ev(`document.querySelector('.oc-col:last-child').textContent.includes('QA파트')`), '본부(경영지원본부) 바로 아래 파트 추가 → 그 본부 열에 카드 표시');
const rgRows = await ev(`[...document.querySelectorAll('[data-rg$=".type"]')].map(sel=>{const id=sel.dataset.rg.split('.')[0]; const f=x=>!!document.querySelector('[data-rg="'+id+'.'+x+'"]'); return {t:sel.value, start:f('start'), end:f('end'), brk:f('brk'), target:f('target')};})`);
ok(rgRows.length === 4 && rgRows.filter(r => r.t === 'fixed' || r.t === 'flex').every(r => r.start && r.end && r.brk) && rgRows.filter(r => r.t === 'field').every(r => r.start && r.end && r.brk) && (await ev(`[...document.querySelector('[data-rg="R3.brk"]').options].map(o=>o.value).join()`)) === '30,60,90,120' && (await text()).includes('기준 직군(일반 근무)과 같음') && rgRows.filter(r => r.t === 'free').every(r => !r.start && !r.end && r.brk && r.target), '근로제도 표: 일반·시차·외근은 출근·퇴근·휴게 입력(주간 근무시간 자동 계산), 자율은 출근·퇴근·휴게 없이 주간 근무시간만 입력');
await ev(`(()=>{const i=document.querySelector('[data-rg$=".target"]'); i.value='35'; i.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(900);
ok((await ev(`document.querySelector('[data-rg$=".target"]').value`)) === '35', '자율 근무: 주간 근무시간(35h)만 입력해 저장');
const hasBrkAt = await ev(`[...document.querySelectorAll('[data-rg$=".type"]')].map(sel=>[sel.value, !!document.querySelector('[data-rg="'+sel.dataset.rg.split('.')[0]+'.brkAt"]')])`);
ok(hasBrkAt.every(([t, h]) => h === (t === 'fixed' || t === 'flex')), '휴게 시작 시각은 일반·시차만 입력(자율·외근은 시간만)');
// 외근직 52시간 초과: 시간은 바꿔지되 저장만 안 되고 경고(입력값 유지), 52 미만이면 저장
await ev(`(()=>{const h=document.querySelector('[data-rg="R3.end"] [data-part="h"]'); h.value='8'; h.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(900);
ok((await ev(`document.querySelector('[data-rg="R3.end"] [data-part="h"]').value`)) === '8' && (await ev(`document.getElementById('toast').textContent`)).includes('52시간') && (await ev(`document.querySelector('[data-rg="R3.end"] [data-part="h"]').getAttribute('aria-invalid')`)) === 'true', '외근직 퇴근을 늘려 52시간 이상이 되면 경고만 뜨고, 바꾼 시각은 그대로 남음(저장 안 됨)');
await ev(`(()=>{const h=document.querySelector('[data-rg="R3.end"] [data-part="h"]'); h.value='7'; h.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(900);
ok((await ev(`document.querySelector('[data-rg="R3.end"] [data-part="h"]').value`)) === '7' && (await ev(`document.getElementById('toast').textContent`)).includes('저장'), '52시간 미만으로 되돌리면 정상 저장');
const tpInfo = await ev(`(()=>{const w=document.querySelector('[data-rg="R1.end"]'); return [...w.querySelectorAll('select')].map(x=>[x.dataset.part, x.value, [...x.options].map(o=>o.textContent).join(',')]);})()`);
ok(tpInfo[0][2] === '오전,오후' && tpInfo[1][2].startsWith('0시,1시') && tpInfo[1][2].endsWith('11시') && tpInfo[2][2] === '00분,15분,30분,45분' && tpInfo[0][1] === '1' && tpInfo[1][1] === '6' && tpInfo[2][1] === '0', '시각 선택: [오전/오후][0~11시][00·15·30·45분], 퇴근 18:00 = 오후 6시 00분');
await ev(`(()=>{const w=document.querySelector('[data-rg="R1.end"]'); const m=w.querySelector('[data-part="m"]'); m.value='45'; m.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(900);
ok((await ev(`document.querySelector('[data-rg="R1.end"] [data-part="m"]').value`)) === '45' && (await ev(`document.querySelector('[data-total="R1"]').textContent.trim()`)) === '43.8h', '분을 45분으로 고르면 저장되고 총 주간 근무시간 재계산(18:45 → (9h45m-휴게1h)×5 = 43.8h)');
await ev(`(()=>{const m=document.querySelector('[data-rg="R1.end"] [data-part="m"]'); m.value='0'; m.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(900);
const bad52 = await ev(`(async()=>{const h={'Content-Type':'application/json',Authorization:'Bearer '+localStorage.getItem('wh_token')}; const b=location.origin.includes('5500')?location.origin.replace('5500','8000'):location.origin; const r1=await fetch(b+'/admin/regimes/R1',{method:'PATCH',headers:h,body:JSON.stringify({start:'06:00',end:'18:00'})}); const r2=await fetch(b+'/admin/regimes/R1',{method:'PATCH',headers:h,body:JSON.stringify({target:10})}); return [r1.status,(await r2.json()).target];})()`);
ok((await text()).includes('주간 근무시간') && !(await ev(`document.querySelector('[data-rg$=".target"]:not([data-rg^="R4"])')`)) && !(await ev(`[...document.querySelectorAll('.dtbl th')].some(h=>h.textContent.trim()==='적용')`)) && (await ev(`document.querySelector('[data-total="R1"]').textContent.trim()`)) === '40h', '총 주간 근무시간 자동 계산: 일반 근무 (18:00-09:00-휴게60분)×5 = 40h');
ok(bad52[0] === 422 && bad52[1] === 40, '주 52시간 이상((12h-1h)×5=55h)은 저장 불가, 주간 근무시간 직접 입력은 무시(자동 계산 40h)');
t = await text();
ok(['기본 사항','직군별 특성','내근직 · 시차직','외근직','자율직','GPS 인정 시간대','승인된 연장근무 신청분만','주 52시간'].every(x => t.includes(x)), '근로제도 처리 내용: 기본 사항 + 내근·시차/외근/자율 직군별 카드');
// 직원 목록/인사정보: 조직 전체 경로
await admTab('staff');
t = await text();
ok(t.includes('개발본부 › 개발1팀 › 백엔드파트') && t.includes('경영지원본부 › 재무팀') && t.includes('경영지원본부'), '직원 목록: 본부›팀›파트 / 본부›팀 / 본부 경로 표시');
ok(['사번·고용형태', '근로제도', '입사일·재직', '시급', '올해 배정 연차', '내년 배정 예정', '기초 이월'].every(h => t.includes(h)) && t.includes('재직 4년 9개월') && t.includes('차장\n현직급 체류 4년 9월') && t.includes('잔여 16.0일') && t.includes('백엔드파트 설정') && t.includes('개별 지정') && /17일 02\/01/.test(t), '직원 목록: 입력값 전체 + 재직 기간·올해 배정·내년 배정 예정 연차');
await ev(`document.querySelector('[data-act="staff-open"]').click()`); await sleep(700);
const orgOpts = await ev(`[...document.getElementById('hr-org').options].map(o=>o.textContent.trim())`);
ok(orgOpts.some(x => x.startsWith('개발본부 › 인프라파트')) && orgOpts.some(x => x.startsWith('경영지원본부 › QA파트')) && orgOpts.some(x => x.startsWith('개발본부 › 개발1팀 › 백엔드파트')) && orgOpts.some(x => x.startsWith('경영지원본부 (본부)') || x.startsWith('경영지원본부  (본부)')),
  '인사정보 조직 선택: 본부 › 팀 › 파트 · 본부 › 팀 · 본부 › 파트 · 본부 모두 선택 가능');
// 슬라이드 모달: 목록은 전체 화면에 그대로, 수정은 오른쪽 슬라이드 창
ok(await ev(`!!document.querySelector('.sheet[role="dialog"]') && document.querySelectorAll('.dtbl tbody tr').length >= 4 && getComputedStyle(document.querySelector('.sheet')).position === 'fixed' && document.querySelector('.sheet').getBoundingClientRect().right >= innerWidth - 2`), '직원 수정: 목록은 전체 화면에 유지, 수정 폼은 오른쪽 슬라이드 모달');
ok((await ev(`document.querySelector('.sheet-head').textContent`)).includes('수정') && (await ev(`!!document.querySelector('.sheet [data-act="staff-save"]')`)), '슬라이드 모달: 제목·저장 버튼');
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(400);
ok(!(await ev(`!!document.querySelector('.sheet')`)), 'Esc 로 슬라이드 모달 닫기');
await click('[data-act="staff-new"]');
ok((await ev(`document.querySelector('.sheet-head').textContent`)).includes('직원 등록') && await ev(`!!document.getElementById('nw-name') && !!document.getElementById('nw-email')`), '[직원 등록] → 슬라이드 모달(이름·이메일·인사정보)');
await ev(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));}; set('nw-name','신규직원'); set('nw-email','new.staff@company.kr'); set('hr-empNo','E-0099'); set('hr-rank','사원'); set('hr-hire','2026-11-02'); set('hr-org','o2'); set('hr-site','s1');})()`);
await click('[data-act="staff-create"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('등록했습니다') && (await text()).includes('신규직원') && (await text()).includes('E-0099') && !(await ev(`!!document.querySelector('.sheet')`)), '직원 등록 → 목록에 추가되고 모달 닫힘');
await click('[data-act="page"][data-id="set"]');
await admTab('leave');
t = await text();
ok(t.includes('직원별 연차 현황') && t.includes('김서연') && t.includes('연차(입사 5주년)') && t.includes('입사일 기준 (만 1년 후)'), '연차 관리 탭: 직원별 잔여·다음 부여 예정·부여 규칙');
await ev(`document.querySelector('[data-act="lv-toggle"]').click()`); await sleep(500);
t = await text(); ok(t.includes('최근 3년 미사용분') && /2026년 \d+\.\d · 2025년 \d+\.\d · 2024년 \d+\.\d/.test(t) && !/\d+\.\d\d일/.test(t.split('직원별 연차 현황')[1]?.split('부여 규칙')[0] || ''), '연차 관리: 잔여 소수 1자리, 최근 3년 미사용분을 연도별로 표시');
ok((await text()).includes('연차(입사 6주년)'), '직원 연차 내역(부여 원장) 펼침');
await click('[data-act="lv-run"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('부여'), '연차 자동 부여 일괄 실행');
await ev(`document.getElementById('lr-thr').value='85'`);
await click('[data-act="lv-rules"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('연차 규칙을 저장했습니다') && (await ev(`document.getElementById('lr-thr').value`)) === '85', '소유자: 월차 출근율 기준 변경 저장');
await ev(`document.getElementById('ad-d').value='-1'; document.getElementById('ad-r').value='시연 조정'`);
await click('[data-act="lv-adjust"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('조정했습니다'), '연차 조정(사유 필수) 처리');
// ---- 모바일 전용(GPS): PC 에서는 출근·퇴근 기록 불가, 외근직은 외근으로만 기록 ----
await click('[data-act="logout"]'); await click('[data-act="login"][data-uid="u_jh"]');
await type('출근'); await enter(); await sleep(900);
t = await text();
ok(t.includes('박지훈 과장님은 외근직이십니다') && t.includes('외근으로 기록만 남기겠습니다') && t.includes('외근 기록을 남겼습니다'), '외근직: 출근하기 → "외근직이십니다. 기록 남기겠습니다" + 외근으로 기록(질문 없이)');
await send('Page.navigate', { url: URL_ + '?sim=0' }); await sleep(1500);
await type('/출근'); await enter(); await sleep(500);
t = await text();
ok(t.includes('외근직은 출근·퇴근이 없습니다. 외근 기록은 모바일에서 GPS로 남겨 주세요.') && !(await ev(`!!document.querySelector('[data-act="chat-ask"]')`)), 'PC(모바일 아님): 외근직 출근 명령은 "모바일에서 GPS로" 안내, 기록 질문 없음');
ok(!t.includes('퇴근 기록 없음'), '외근직: 지난 열린 출근(11/25 직출근)이 있어도 철야/퇴근 누락 질문을 되풀이하지 않음');
await click('[data-act="page"][data-id="att"]'); await sleep(700); await click('[data-act="att-sec"][data-id="att"]');
ok(!(await ev(`!!document.querySelector('[data-act="punch"]')`)) && (await text()).includes('출퇴근은 모바일 my AI'), '근태 화면: 출근·퇴근 버튼 없음 + 모바일 my AI 에서 기록한다는 안내');
await send('Page.navigate', { url: URL_ + '?sim=1' }); await sleep(1500);
await click('[data-act="logout"]'); await click('[data-act="login"][data-uid="u_owner"]');
// ---- RAG 자료 업로드: 설정 > MCP 연결 아래 ----
const ragDir = mkdtempSync(join(tmpdir(), 'rag-e2e-')); const rf = (n, c) => { const f = join(ragDir, n); writeFileSync(f, c); return f; };
const setFiles = async (sel, files) => { const d = await send('DOM.getDocument', { depth: 1 }); const q = await send('DOM.querySelector', { nodeId: d.result.root.nodeId, selector: sel }); await send('DOM.setFileInputFiles', { files, nodeId: q.result.nodeId }); await sleep(900); };
await click('[data-act="page"][data-id="set"]');
await click('[data-act="set-sub"][data-id="mcp"]'); await clickIf('[data-act="conn-tab"][data-id="mcp"]');
t = await text();
ok(t.includes('MCP 연결') && t.includes('RAG 자료 업로드') && t.includes('최대 10개') && t.includes('제목') && t.includes('요약') && await ev(`document.querySelector('[data-rag-files="new"]').accept === '.txt,.md,.pdf,.doc,.docx'`), 'MCP 연결 아래 RAG 자료 영역: 제목·요약·파일 선택(txt,md,pdf,doc,docx)');
await ev(`(()=>{const set=(id,v)=>{const e=document.getElementById(id); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true}));}; set('rag-t','근태 규정'); set('rag-s','사내 근태·휴가 규정 모음');})()`);
await setFiles('[data-rag-files="new"]', [rf('규정1.txt', '근무 규정'), rf('안내.md', '# 안내'), rf('매뉴얼.pdf', '%PDF-1.4 test'), rf('실행.exe', 'MZ')]);
t = await text();
ok(t.includes('규정1.txt') && t.includes('안내.md') && t.includes('매뉴얼.pdf') && !t.includes('실행.exe 3') && (await ev(`document.getElementById('toast').textContent`)).includes('실행.exe: txt, md, pdf, doc, docx 만'), '파일 선택: 허용 3개만 목록에 담기고 exe 는 형식 안내와 함께 거절');
await click('[data-act="rag-create"]');
t = await text();
ok(t.includes('근태 규정') && t.includes('사내 근태·휴가 규정 모음') && t.includes('파일 3/10') && t.includes('매뉴얼.pdf'), '자료 등록 → 제목·요약·파일 3/10 이 카드로 표시');
const ragSet = await ev(`document.querySelector('.rag-set[data-set]').dataset.set`);
await setFiles(`[data-rag-files="${ragSet}"]`, Array.from({ length: 8 }, (_, i) => rf(`추가${i}.txt`, 'hello ' + i)));
t = await text();
ok(t.includes('파일 10/10') && await ev(`document.querySelector('[data-rag-files="${ragSet}"]').disabled === true`) && t.includes('파일 10개를 모두 올렸습니다'), '같은 자료에 파일 10개까지 올리면 추가 영역이 잠김(최대 10개)');
await click('[data-act="rag-del-file"]');
await click('.dlg [data-dlg="yes"]');
t = await text();
ok(t.includes('파일 9/10') && await ev(`document.querySelector('[data-rag-files="${ragSet}"]').disabled === false`), '파일 삭제 → 9/10, 다시 추가 가능');
await send('Page.navigate', { url: URL_ }); await sleep(1500);
await click('[data-act="page"][data-id="set"]'); await click('[data-act="set-sub"][data-id="mcp"]'); await clickIf('[data-act="conn-tab"][data-id="mcp"]');
ok((await text()).includes('근태 규정') && (await text()).includes('파일 9/10'), '새로고침 후에도 자료·파일 유지(서버 저장)');
await click('[data-act="rag-del-set"]');
await click('.dlg [data-dlg="yes"]');
ok(!(await text()).includes('사내 근태·휴가 규정 모음') && (await text()).includes('등록된 자료가 없습니다'), '자료 삭제(확인창) → 목록에서 사라짐');
await click('[data-act="set-sub"][data-id="admin"]');
// ---- 로그·모니터링: 감사 / 오류 코드 / 접속 시간 / AI 토큰 ----
await click('[data-act="page"][data-id="set"]');
await admTab('audit');
t = await text();
ok(t.includes('로그·모니터링') && t.includes('감사 로그') && t.includes('오류 코드') && t.includes('접속 시간') && t.includes('AI 토큰') && t.includes('근로제도 수정') && /(출근|퇴근) \d\d:\d\d→\d\d:\d\d|휴게\(분\) \d+→\d+/.test(t), '로그·모니터링: 4개 보기, 감사 로그 비고에 변경 전→후 값');
await click('[data-act="mon-sub"][data-id="errors"]');
t = await text();
ok(t.includes('오류 코드') && t.includes('영향 사용자') && t.includes('서버 오류') && (t.includes('forbidden') || t.includes('이 날 기록된 오류가 없습니다')), '오류 코드 보기: 코드별 건수·영향 사용자, 서버 오류 구분');
await click('[data-act="mon-sub"][data-id="access"]');
t = await text();
ok(t.includes('최초 접속') && t.includes('마지막 접속') && t.includes('김서연') && t.includes('한대표') && /\d\d:\d\d/.test(t), '접속 시간 보기: 직원별 하루 최초·마지막 접속, 기기');
await click('[data-act="mon-day"][data-d="-1"]');
ok((await ev(`document.getElementById('mon-day').value`)) === '2026-11-26' && (await text()).includes('접속 없음'), '접속 시간: 전날로 이동(기록 없는 날은 "접속 없음")');
await click('[data-act="mon-sub"][data-id="ai"]');
t = await text();
ok(t.includes('입력 토큰') && t.includes('출력 토큰') && t.includes('호출 종류별'), 'AI 토큰 보기: 사용자별 일간 입력/출력 토큰');
await click('[data-act="mon-sub"][data-id="audit"]');
// ---- 관리자 지정: 전사 관리자 / 조직 관리자 ----
await click('[data-act="page"][data-id="set"]');
await admTab('grant');
t = await text();
ok(t.includes('전사 관리자') && t.includes('조직 관리자') && t.includes('이한솔'), '관리자 지정 탭: 전사/조직 관리자 구분, 시드 조직 관리자(이한솔) 표시');
const sel = `[data-glevel="u_jh"]`;
await ev(`(()=>{const e=document.querySelector('${sel}'); e.value='org'; e.dispatchEvent(new Event('change',{bubbles:true}));})()`); await sleep(500);
ok(await ev(`!!document.querySelector('[data-gorg="u_jh"]')`), '[조직 관리자] 선택 시 담당 조직(본부·팀·파트) 체크 목록 표시');
await click('[data-act="grant"][data-id="u_jh"][data-on="1"]');
ok((await ev(`document.getElementById('toast').textContent`)).includes('담당 조직'), '담당 조직 없이 지정하면 서버가 거절(조직 필수)');
await ev(`(()=>{const c=[...document.querySelectorAll('[data-gorg="u_jh"]')].find(x=>x.value==='o5'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await click('[data-act="grant"][data-id="u_jh"][data-on="1"]');
t = await text(); ok(t.includes('조직 관리자') && t.includes('프론트파트'), '박지훈을 조직 관리자(프론트파트)로 지정');
await click('[data-act="logout"]'); await click('[data-act="login"][data-uid="u_tl"]');
await click('[data-act="page"][data-id="set"]');
const admTabs = await ev(`[...document.querySelectorAll('[data-act="adm-grp"]')].flatMap(b=>b.dataset.leaves.split(' '))`);
ok((admTabs.length === 6 && ['chk', 'week', 'staff', 'leave', 'contract', 'pay'].every(k => admTabs.includes(k))), '조직 관리자 화면: 근태 확인·현황/마감·직원·연차 + v5.8 계약서·급여 계산(조회만) 탭만(' + admTabs + ')');
t = await text();
ok(t.includes('조직 관리자') && t.includes('개발본부 › 개발1팀') && !t.includes('로그·모니터링') && !t.includes('가입 신청'), '조직 관리자: 담당 조직 안내 표시, 가입 신청·로그 모니터링 없음');
await admTab('staff');
t = await text();
ok(t.includes('김서연') && t.includes('박지훈') && !t.includes('오지원') && !t.includes('한대표') && !(await ev(`!!document.querySelector('[data-act="staff-open"]')`)), '조직 관리자: 담당 조직(개발1팀) 직원만 조회, 수정 버튼 없음');
await admTab('chk');
ok((await text()).includes('김서연') && !(await text()).includes('오지원'), '조직 관리자: 근태 확인은 담당 직원 것만');
ok(errors.length === 0, '브라우저 콘솔 예외 없음 ' + (errors.length ? JSON.stringify(errors) : ''));
console.log(`${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill(); process.exit(process.exitCode || 0);
