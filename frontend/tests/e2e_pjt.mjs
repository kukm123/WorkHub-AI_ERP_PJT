// PJT수행·등록·완료 브라우저 E2E (실제 Edge/Chrome, 의존 패키지 없음, Node 22+).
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9341', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9341/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

// ---------- PJT수행 ----------
await login('u_me');
const tabs = await ev(`[...document.querySelectorAll('#nav .tab')].map(b=>b.className)`);
ok(tabs.every(c => !c.includes('planned')), 'PJT 3개 탭이 더 이상 예정(흐림) 표시가 아님');
await click('[data-act="page"][data-id="pjt"]');
let t = await text();
ok(t.includes('현장점검 모바일앱') && (await ev(`document.querySelector('.m-left .item.on')?.dataset.id`)) === 'p_demo2', '처음엔 가장 최근 진행 PJT 선택');
await click('[data-act="pjt-open"][data-id="p_demo1"]');
t = await text();
// 사용 방법(v4.79 시연 모달): 처음 한 번 자동으로 열림, 나에게만 보임
ok(t.includes('이 방에서 할 수 있는 일') && t.includes('내 역할: PM') && t.includes('내 역할로 가능') && await ev(`!!document.querySelector('.demo-view .pd-pick')`), '사용 방법: 처음 들어오면 시연 모달(기능 목록) 자동으로 열림');
await click('.demo-view [data-act="pjt-try"][data-cmd="/할일 회의록 정리 ~내일"]');
ok(await ev(`document.getElementById('pjt-inp').value`) === '/할일 회의록 정리 ~내일' && !(await ev(`!!document.querySelector('.demo-view')`)), '[입력해 보기] → 모달 닫고 입력창에만 채움(보내지 않음)');
const nMsg = await ev(`document.querySelectorAll('#pjt-chat .mrow, #pjt-chat .sys').length`);
await say('/도움말');
ok(await ev(`!!document.querySelector('.demo-view')`) && await ev(`document.querySelectorAll('#pjt-chat .mrow, #pjt-chat .sys').length`) === nMsg, '/도움말 → 시연 모달만 열림(방에 글이 올라가지 않음)');
await click('[data-act="pd-close"][data-esc]');
ok(!(await ev(`!!document.querySelector('.demo-view')`)), '닫기');
// 증빙 문서: 대화창에 끌어다 놓기 → 제목 입력 → 업로드 → 카드(키 없음: 저장만) · txt 는 md 보기
const dropFile = (name, body, type) => ev(`(()=>{const el=document.querySelector('.m-center'); const dt=new DataTransfer(); dt.items.add(new File([${JSON.stringify(body)}], ${JSON.stringify(name)}, {type:${JSON.stringify(type)}}));
  el.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt})); return true;})()`)
  .then(() => sleep(300)).then(() => ev(`!!document.querySelector('.doc-drop')`)).then(async shown => {
    await ev(`(()=>{const el=document.querySelector('.m-center'); const dt=new DataTransfer(); dt.items.add(new File([${JSON.stringify(body)}], ${JSON.stringify(name)}, {type:${JSON.stringify(type)}}));
      el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`); await sleep(500); return shown; });
ok(await dropFile('견적서.pdf', '%PDF-1.4 test', 'application/pdf'), '파일을 끌어오면 "여기에 놓으면 증빙 문서로 올립니다" 표시');
t = await text();
ok(await ev(`!!document.querySelector('.doc-up')`) && t.includes('견적서.pdf') && t.includes('외부 처리 안내') && await ev(`document.activeElement?.id`) === 'fd-title', '놓으면 업로드 창(파일명·외부 처리 안내) + 제목 입력칸에 포커스');
await click('[data-act="fd-up"]');
ok((await toastT()).includes('문서 제목을 입력'), '제목 없이 업로드 → 안내');
await setv('#fd-title', '개발 서버 견적서');
await click('[data-act="fd-up"]'); await sleep(3500);
t = await text();
ok(t.includes('증빙 문서 · 김서연') && t.includes('개발 서버 견적서') && t.includes('텍스트 없음') && t.includes('AI OCR 을 쓰지 않아') && !t.includes('AI 요약(300자)') && !(await ev(`!!document.querySelector('.doc-up')`)), '업로드 → 문서 카드 · 글자 없는 PDF: "텍스트 없음"(AI OCR 안 함), 요약 없음');
await dropFile('회의록.txt', '주간 회의록 · 결정: 12월 배포', 'text/plain');
await setv('#fd-title', '주간 회의록');
await ev(`document.getElementById('fd-title').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`); await sleep(3500);
await ev(`[...document.querySelectorAll('.doc-card [data-act="fd-md"]')].pop().click()`); await sleep(900);
t = await text();
ok(t.includes('주간 회의록') && (await ev(`(document.querySelector('.doc-p-orig')?.textContent||'')`)).includes('결정: 12월 배포') && (await ev(`(document.querySelector('.doc-p-md')?.textContent||'')`)).includes('결정: 12월 배포'), 'Enter 로 업로드 · txt 는 서버에서 md 변환 → [원본·md 보기] 좌우 모달');
await click('[data-act="fd-md-close"]');
t = await text();
ok(t.includes('통합 ERP 고도화') && t.includes('현장점검 모바일앱') && t.includes('사내 포털 개편'), '좌측: 진행 2 + 완료 보관 1');
ok(t.includes('주문 API 에러 원인 분석') && t.includes('개발 서버 (R760)') && t.includes('인건비 소진율 82%'), '대화방: 할일·발주 카드·예산 경고');
ok(t.includes('승인 대기 1') && t.includes('배분 / 소진율') && t.includes('M/M') && t.includes('칸반'), '우측 패널: 승인 대기·예산·인력·칸반');
await shot('pjt-room');
await say('/할일 @박지훈 배포 체크리스트 작성 ~12/20');
t = await text();
ok(t.includes('배포 체크리스트 작성') && t.includes('담당 박지훈') && t.includes('마감 12/20'), '/할일 → 할일 카드(담당·마감)');
await click('[data-act="pjt-task"][data-to="doing"]');
t = await text();
ok(t.includes('상태 변경') && t.includes('할일 → 진행중'), '진행 시작 → 상태 변경 시스템 메시지');
await click('[data-act="pjt-ord"][data-do="approve"]');
t = await text();
ok(t.includes('발주 승인 · 개발 서버 (R760)') && (await toastT()).includes('예산에서 차감'), 'PM 발주 승인 → 예산 차감 메시지');
await click('[data-act="pjt-pick"][data-cmd="/발주"]'); await setv('#po-item', '스토리지'); await setv('#po-qty', '2'); await setv('#po-price', '15000000'); await click('#po-ok');   // v4.78: 발주는 양식으로
await click('[data-act="pjt-ord"][data-do="approve"]');
t = await text();
ok(t.includes('재료/장비비 소진율') && t.includes('임계치 80% 초과'), '80% 처음 넘으면 예산 경고');
await say('@에이전트 예산 소진 현황 알려줘');
t = await text();
ok(t.includes('예산 소진 현황') && t.includes('80% 초과'), '@에이전트 읽기 → 예산 요약 카드');
await say('@에이전트 로그 정리 할일 등록해줘 ~12/10');
ok((await text()).includes('아직 실행되지 않음'), '@에이전트 쓰기 → 제안 카드(아직 실행 안 됨)');
await click('[data-act="pjt-prop"][data-ok="1"]');
t = await text();
ok(t.includes('제안 승인 · 할일 등록 · 로그 정리'), 'PM이 제안 승인 → 할일 등록');
await click('[data-act="pjt-gate-propose"]');
ok((await text()).includes('단계 게이트 · 개발 → 테스트'), '단계 전환 제안 → 게이트 카드');
await click('[data-act="pjt-gate"][data-ok="1"]');
t = await text();
ok(t.includes('개발 완료 → 테스트 시작') && t.includes('조건부 승인'), '조건부 승인 → 다음 단계');
await say('/스레드 QA 논의');
t = await text();
ok(t.includes('# QA 논의') && t.includes("서브 스레드 'QA 논의' 개설"), '/스레드 → 좌측 스레드 추가');
await click('[data-act="pjt-th"][data-id="main"]');
// 말풍선 → 할일
await say('캐시 만료 정책 정리 필요');
await click('[data-act="pjt-msg2task"]');
ok((await text()).includes('말풍선에서 할일로 등록'), '말풍선 → 할일로 등록');
// 권한표
await click('[data-act="pjt-perm"]');
ok(await ev(`!!document.querySelector('[data-perm="PL|budget"]')`), 'PM은 역할별 권한표를 바꿀 수 있음');
// 완료 프로젝트 열람
await click('[data-act="pjt-open"][data-id="p_demo0"]');
t = await text();
ok(t.includes('완료된 프로젝트는 읽기 전용') && !(await ev(`!!document.getElementById('pjt-inp')`)) && t.includes('반납'), '완료 PJT: 읽기 전용(입력창 없음)·정산 표시');
// 구매 담당(오지원, P1 · 구매 그룹: 할일 읽기, 발주 제안) 권한 + 구매 계획에서 발주
await login('u_fm');
await click('[data-act="page"][data-id="pjt"]');
await click('[data-act="pjt-open"][data-id="p_demo1"]');
t = await text();
ok(t.includes('구매 계획 · 주요 장비/품목') && t.includes('스토리지 확장') && t.includes('배분 54.2%') && t.includes('구매 담당'), '우측: 구매 계획·결의 비율 배분·직접 기재 역할 표시');
ok(t.includes('내 역할: 구매 담당') && t.includes('프로젝트·할일 제안 권한 필요'), '사용 방법: 역할별로 가능/불가 표시(구매 그룹은 할일 불가)');
await click('[data-act="pd-close"][data-esc]');
await say('/할일 화면 시안');
ok((await text()).includes('제안 권한이 필요'), '구매 그룹 /할일 → 권한 안내');
ok(!(await ev(`!!document.querySelector('[data-act="pjt-gate-propose"]')`)), '구매 그룹에게 단계 전환 버튼 없음');
await click('[data-act="pjt-pur-order"][data-id="pp3"]');
t = await text();
ok(t.includes('APM 모니터링 라이선스') && t.includes('PM 승인 대기 중'), '구매 계획에서 바로 발주 요청 → 계획 연결 발주 카드');
await login('u_me'); await click('[data-act="page"][data-id="pjt"]'); await click('[data-act="pjt-open"][data-id="p_demo1"]');
await click('[data-act="pjt-ord"][data-do="approve"]');
ok((await text()).includes('제경비 차감'), 'PM 승인 → 계획의 예산 항목(제경비)에서 차감');

// 전사 관리자: 투입 인력이 아니어도 대화는 참여(업무 처리는 불가)
await login('u_fm');
await click('[data-act="page"][data-id="pjt"]');
await click('[data-act="pjt-open"][data-id="p_demo2"]');
t = await text();
ok(t.includes('대화만 참여합니다') && await ev(`!!document.getElementById('pjt-inp')`) && !(await ev(`!!document.querySelector('[data-act="pjt-gate-propose"]')`)), '전사 관리자: 투입 인력이 아니면 대화만 참여(입력창은 표시, 업무 버튼 없음)');
await say('일정 확인 부탁드립니다');
ok((await text()).includes('일정 확인 부탁드립니다'), '전사 관리자 메시지 전송');
await say('/할일 관리자 보고서');
ok((await text()).includes('투입 인력만') && !(await ev(`[...document.querySelectorAll('.m-right')].some(e=>e.innerText.includes('관리자 보고서'))`)), '전사 관리자 /할일 → 투입 인력만 안내, 등록되지 않음');
// 소유자: 투입되지 않아도 PM 권한(v4.67)
await login('u_owner');
await click('[data-act="page"][data-id="pjt"]');
await click('[data-act="pjt-open"][data-id="p_demo2"]');
t = await text();
ok(!t.includes('대화만 참여합니다') && t.includes('내 역할 PM'), '소유자: 투입되지 않아도 PM 권한으로 참여(v4.67)');
await say('/할일 소유자 보고서');
ok(await ev(`[...document.querySelectorAll('.m-right')].some(e=>e.innerText.includes('소유자 보고서'))`), '소유자 /할일 → 칸반에 등록');
// ---------- PJT등록 ----------
await login('u_me');
await click('[data-act="page"][data-id="reg"]');
t = await text();
ok(t.includes('예산 결의서') && t.includes('이한솔(결재)') && t.includes('통보 오지원'), '등록: 추천 결재선(결재 = 팀장, 통보 = 재무)');
ok(await ev(`document.querySelectorAll('.ppl-row').length`) === 1, '투입 인력 목록은 처음엔 기안자만(조직원 전체를 늘어놓지 않음)');
// 결재선: 조직도에서 결재자 추가(순서대로)
await click('[data-act="op-toggle"][data-key="ln-appr"]');
ok(await ev(`!!document.querySelector('.op-tree')`) && (await text()).includes('개발본부'), '결재자 추가 → 조직도 선택 창');
await setv('#op-q-ln-appr', '한대표');
await click('[data-act="op-pick"][data-key="ln-appr"][data-id="u_owner"]');
await click('[data-act="op-toggle"][data-key="ln-appr"]');
t = await text();
ok(t.includes('이한솔(결재 1)') && t.includes('한대표(결재 2)') && t.includes('통보(결재 없이 열람): 오지원'), '결재 1·2 + 통보가 결의서에 반영');
ok(await ev(`document.querySelector('[data-act="reg-submit"]').disabled`), '필수값 없으면 상신 버튼 비활성');
ok((await text()).includes('프로젝트 구분을 고르세요') && await ev(`[...document.querySelectorAll('#rg-kind option')].map(o=>o.value).join(',')`) === ',제안,CRM,구축,유지보수,생산', '구분 미선택 → 오류 · 기본 구분 5개(v4.56)');
await setv('#rg-kind', '구축', 'change');
await setv('#rg-name', '물류 대시보드 구축');
ok((await text()).includes('[구축] 물류 대시보드 구축'), '결의서 사업명: [구분] 프로젝트명');
await setv('#rg-client', '대한물류');
// 예산 자동 산정: 총액 = (인건비 + 구매 + 외주비 + 기타비용) / 0.88, 제경비 12%
const split = () => ev(`document.getElementById('reg-split').innerText.replace(/\\s+/g,' ')`);
await setv('#rg-out', '10000000');
let sp = await split();
ok(sp.includes('62.1% · 24,000,000원') && sp.includes('25.9% · 10,000,000원') && sp.includes('12% · 4,636,364원') && sp.includes('총 PJT 투입 비용 38,636,364원'), '예산 자동 산정: (인건비 2,400만 + 외주비 1,000만) ÷ 0.88, 제경비 12%');
// 단계 방식: 정량형 ↔ 정성형(n단계·명칭 직접 기재)
await setv('[data-stype="quant"]', true, 'change');
await setv('#rg-smet', '현장 설치 대수'); await setv('#rg-stgt', '120'); await setv('#rg-sunit', '대');
ok((await text()).includes('정량형 · 현장 설치 대수 목표 120대'), '정량형: 지표·목표·단위 → 결의서 단계 구성');
await setv('[data-stype="qual"]', true, 'change');
await setv('#rg-stn', '3', 'change');
ok(await ev(`document.querySelectorAll('[data-stname]').length`) === 3, '정성형: 단계 수 3 → 명칭 칸 3개');
await setv('#rg-stname-2', '');
ok((await text()).includes('3단계 명칭을 입력하세요'), '빈 단계 명칭 → 오류');
await setv('#rg-stname-2', '구축');
ok((await text()).includes('정성형 3단계 · 착수 → 설계 → 구축'), '단계 명칭 직접 기재 → 결의서 반영');
await click('[data-act="op-toggle"][data-key="ppl"]');
await setv('#op-q-ppl', '박지훈');
await click('[data-act="op-pick"][data-key="ppl"][data-id="u_jh"]');
await setv('#op-q-ppl', '');
await click('[data-act="op-fold"][data-key="ppl"][data-id="o1"]');
await click('[data-act="op-fold"][data-key="ppl"][data-id="o2"]');
await click('[data-act="op-pick"][data-key="ppl"][data-id="u_tl"]');
await click('[data-act="op-toggle"][data-key="ppl"]');
ok(await ev(`document.querySelectorAll('.ppl-row').length`) === 3, '조직도(검색·트리 펼치기)에서 2명 선택 → 선택한 사람만 목록에');
await setv('[data-regk="u_jh"]', 'PL', 'change');
ok((await text()).includes('이한솔: 역할을 직접 적어 주세요'), '직접 기재 역할이 비면 오류');
await setv('#rt-u_tl', '백엔드 개발');
await setv('[data-regk="u_tl"]', 'PM', 'change');
ok((await text()).includes('PM은 한 명만'), 'PM 두 명이면 오류');
await setv('[data-regk="u_tl"]', 'etc', 'change');
await setv('#rt-u_tl', '백엔드 개발');
await click('[data-act="reg-pur-add"]');
await setv('[data-pur="0|item"]', 'GPU 서버');
ok((await text()).includes('구매 계획 1번: 수량·단가를 입력하세요') && await ev(`document.querySelector('[data-act="reg-submit"]').disabled`), '구매 계획 단가가 비면 오류·상신 비활성');
await setv('[data-pur="0|price"]', '20000000');
sp = await split();
ok(sp.includes('재료/장비비 구매 계획 13.3% · 20,000,000원') && sp.includes('총 PJT 투입 비용 150,000,000원') && !(await ev(`document.querySelector('[data-act="reg-submit"]').disabled`)), '구매 계획 → 재료/장비비·총액에 합산(1억 5,000만원), 상신 가능');
t = await text();
ok(t.includes('김서연(PM 50%)') && t.includes('박지훈(PL 100%)') && t.includes('이한솔(백엔드 개발 100%)') && t.includes('150,000,000원') && t.includes('구매/매입품 계획') && t.includes('GPU 서버') && t.includes('68%'), '미리보기: PM·PL·직접 기재 역할, 결의 비율, 구매 계획');
ok(t.includes('인건비 산정(기준 월 투입금 × 투입율 × 6개월)') && t.includes('8,000,000원') && t.includes('24,000,000원'), '인건비 산정: 차장 800만원 × PM 50% × 6개월 = 2,400만원');
await setv('#rr-u_jh', '50');
t = await text();
ok(t.includes('박지훈(PL 50%)') && t.includes('15,000,000원') && t.includes('132,954,545원'), '투입율 변경 → 과장 500만원 × 50% × 6개월 = 1,500만원, 총액도 다시 계산');
await shot('reg-form');
await click('[data-act="reg-submit"]');
t = await text();
ok(t.includes('BR-2026-') && t.includes('결재 중') && t.includes('현재 결재자: 이한솔'), '상신 → 문서번호·결재 중');
ok(!(await ev(`!!document.querySelector('[data-act="doc-ok"]')`)), '기안자에게는 승인 버튼 없음');
// 팀장 검토
await login('u_tl');
await click('[data-act="page"][data-id="reg"]');
t = await text();
ok(t.includes('내 결재 차례 1'), '팀장: 결재 문서함에 내 차례 1건');
await click('[data-act="doc-open"]');
await click('[data-act="doc-no"]');
ok((await toastT()).includes('반려 사유'), '반려는 사유 필수');
await click('[data-act="doc-ok"]');
ok((await toastT()).includes('다음 결재자'), '결재 1 승인 → 결재 2로 넘어감');
// 결재 2 → PJT 개설
await login('u_owner');
await click('[data-act="page"][data-id="reg"]');
await click('[data-act="doc-open"]');
await click('[data-act="doc-ok"]');
ok((await toastT()).includes('프로젝트 방이 개설'), '결재 2(최종) 승인 → 프로젝트 방 개설');
// 통보 대상(재무): 결재 없이 열람
await login('u_fm');
await click('[data-act="page"][data-id="reg"]');
await click('[data-act="reg-tab"][data-id="notify"]');
await click('[data-act="doc-open"]');
t = await text();
ok(t.includes('통보 받은 문서 1') && t.includes('물류 대시보드 구축') && !(await ev(`!!document.querySelector('[data-act="doc-ok"]')`)), '통보 대상: 통보함에서 열람만(결재 버튼 없음)');
await login('u_me');
await click('[data-act="page"][data-id="reg"]');
await click('[data-act="reg-tab"][data-id="mine"]');
t = await text();
ok(t.includes('승인') && await ev(`!!document.querySelector('[data-act="page"][data-pid]')`), '기안자 문서함: 승인 + PJT 방 이동 버튼');
await click('[data-act="page"][data-pid]');
t = await text();
ok(t.includes('[구축] 물류 대시보드 구축') && t.includes('예산 결의') && t.includes('PJT-2026-023') && t.includes('1. 착수') && t.includes('3. 구축') && t.includes('GPU 서버') && t.includes('배분 65.4%'), '새 프로젝트 방 열림(코드·착수 단계·구매 계획·배분 비율)');

// ---------- PJT완료 ----------
await click('[data-act="page"][data-id="close"]');
t = await text();
ok(t.includes('완료 조건 점검') && t.includes('미충족') && t.includes('예산 정산') && t.includes('사내 포털 개편'), '완료: 점검·정산·보관함');
await setv('#cl-sel', 'p_demo1', 'change'); await sleep(800);
t = await text();
ok(t.includes('구매/매입품 결산') && t.includes('스토리지 확장') && t.includes('미발주') && t.includes('배분(결의)') && t.includes('54.2%'), '완료: 구매/매입품 결산(계획 대비 실제)·결의 비율');
ok(await ev(`document.getElementById('close-submit').disabled`), '산출물·사유 없으면 상신 불가');
await setv('#cd-0', true, 'change'); await setv('#cd-1', true, 'change');
await setv('#cl-force', '고객 요청으로 조기 종료');
ok(!(await ev(`document.getElementById('close-submit').disabled`)), '산출물 확인 + 강제 사유 5자 이상 → 상신 가능');
await shot('close');
await click('#close-submit');
t = await text();
ok(t.includes('CR-2026-') && t.includes('결재 중') && t.includes('구매/매입품 결산(계획 대비 실제)'), '완료 보고 상신 → 결재 중 문서(구매 결산 표 포함)');
ok(t.includes('인건비 정산(투입 M/M') && t.includes('정산일'), '완료 보고: 인건비는 투입 M/M 기준 정산(정산일 표시)');
await click('[data-act="page"][data-id="pjt"]');
await click('[data-act="pjt-open"][data-id="p_demo1"]');
t = await text();
ok(t.includes('완료 보고 결재 중') && !(await ev(`!!document.querySelector('[data-act="pjt-ord"]')`)) && !(await ev(`!!document.querySelector('[data-act="pjt-gate-propose"]')`)) && await ev(`!!document.getElementById('pjt-inp')`),
  '결재 중인 방: 업무 버튼 잠금 · 대화 입력은 가능');
for (const u of ['u_tl']) { await login(u); await click('[data-act="page"][data-id="reg"]'); await click('[data-act="doc-open"]'); await click('[data-act="doc-ok"]'); }
ok((await toastT()).includes('완료·보관'), '결재자(추천: 팀장) 승인 → 완료·보관(재무는 통보)');
await login('u_me');
await click('[data-act="page"][data-id="close"]');
t = await text();
ok(t.includes('통합 ERP 고도화') && /PJT-2026-014 \[유지보수\] 통합 ERP 고도화[\s\S]*열람\(읽기 전용\)/.test(t), '보관함에 통합 ERP 고도화');
await click('[data-act="page"][data-pid="p_demo1"]');
t = await text();
ok(t.includes('프로젝트 완료 처리') && t.includes('완료된 프로젝트는 읽기 전용'), '완료 처리된 방: 읽기 전용');
// 설정 > 관리 > PJT 인건비 기준(소유자)
await login('u_owner');
await click('[data-act="page"][data-id="set"]');
await admTab('labor');
t = await text();
ok(t.includes('기준 월 투입금') && await ev(`document.getElementById('lb-m-exec').value`) === '1000' && await ev(`document.getElementById('lb-m-staff').value`) === '350', 'PJT 인건비 기준: 기본 임원 1,000 · 사원 350만원');
await setv('#lb-m-mid', '550');
await click('[data-act="labor-save"]');
ok((await toastT()).includes('인건비 기준을 저장') && await ev(`document.getElementById('lb-m-mid').value`) === '550', '소유자 저장 → 유지');
await login('u_fm');
await click('[data-act="page"][data-id="set"]');
await admTab('labor');
ok(await ev(`document.querySelector('[data-act="labor-save"]').disabled`), '전사 관리자는 보기만(저장 비활성)');
// 설정 > 관리 > PJT > PJT 구분(v4.56): 관리자가 추가·순서·삭제
await admTab('pkind');
ok(await ev(`[...document.querySelectorAll('[data-pk]')].map(e=>e.value).join(',')`) === '제안,CRM,구축,유지보수,생산', 'PJT 구분 탭: 기본 5개');
await click('[data-act="pk-add"]');
await setv('#pk-5', 'R&D');
await click('[data-act="pk-up"][data-i="5"]');
await click('[data-act="pk-del"][data-i="0"]');
await click('[data-act="pk-save"]');
ok((await toastT()).includes('PJT 구분을 저장') && await ev(`[...document.querySelectorAll('[data-pk]')].map(e=>e.value).join(',')`) === 'CRM,구축,유지보수,R&D,생산', '관리자 저장(추가·위로·삭제) → 유지');
await click('[data-act="page"][data-id="reg"]');
await clickIf('[data-act="reg-new"]');
ok(await ev(`[...document.querySelectorAll('#rg-kind option')].map(o=>o.value).join(',')`) === ',CRM,구축,유지보수,R&D,생산', '프로젝트 등록 구분 목록에 바로 반영');
await click('[data-act="page"][data-id="pjt"]');
ok((await text()).includes('[유지보수] 통합 ERP 고도화'), 'PJT 목록: [구분] 프로젝트명');
// 모바일 폭
await shot('pjt-mobile', 420);
ok(errors.length === 0, '브라우저 콘솔 예외 없음 ' + (errors.length ? JSON.stringify(errors) : ''));
console.log(`${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
