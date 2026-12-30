// v5.7 PJT 대화방 슬랙·디스코드식 기능 E2E: 답글 스레드·반응·수정·삭제·고정·검색·멘션·스레드 설정·새 글 구분선.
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
const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--remote-debugging-port=9397', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'edge-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let targets; for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://localhost:9397/json')).json(); if (targets.length) break; } catch { } await sleep(250); }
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

const enter = async () => { await click('[data-act="page"][data-id="pjt"]'); await click('[data-act="pjt-open"][data-id="p_demo1"]'); await clickIf('[data-act="pd-close"][data-esc]'); };
const row = txt => `[...document.querySelectorAll('#pjt-chat .mrow')].find(r=>r.querySelector('.bubble')?.innerText.includes(${JSON.stringify(txt)}))`;
const rowId = txt => ev(`${row(txt)}?.dataset.mid`);
const actOn = async (txt, act, extra = '') => { const id = await rowId(txt); if (!id) throw new Error('글 없음: ' + txt); await click(`#pjt-chat [data-mid="${id}"] [data-act="${act}"]${extra}`); return id; };
const yes = async () => { await sleep(300); await clickIf('[data-dlg="yes"]'); await sleep(900); };

// 0) 박지훈(PL)이 먼저 방을 한 번 열어 둔다(여기까지 읽은 상태)
await login('u_jh'); await enter();
ok(await ev(`!!document.querySelector('.th-bar .th-tools [data-act="pjt-search"]') && !!document.querySelector('.th-bar [data-act="pjt-pins"]') && !!document.querySelector('.th-bar [data-act="pjt-mine"]')`), '스레드 줄 오른쪽에 🔍 검색 · 📌 고정 · 💬 내 답글');
ok(!(await ev(`!!document.querySelector('.th-bar [data-act="pjt-ts"]')`)), 'PL 은 남이 만든 스레드 설정(⚙) 없음');

// 1) 김서연(PM): 멘션 자동완성 → 보내기 → 강조
await login('u_me'); await enter();
await setv('#pjt-inp', '배포 체크리스트 @박');
ok(await ev(`[...document.querySelectorAll('#m-pop [data-act="pjt-ment"]')].some(b=>b.innerText.includes('@박지훈'))`), '@박 → 투입 인력 이름 고르기(@박지훈)');
await click('#m-pop [data-act="pjt-ment"][data-name="박지훈"]');
ok(await ev(`document.getElementById('pjt-inp').value`) === '배포 체크리스트 @박지훈 ', '고르면 입력창에 @박지훈 채움');
await say('배포 체크리스트 @박지훈 확인 부탁드립니다');
ok(await ev(`${row('배포 체크리스트')}?.querySelector('.ment')?.textContent`) === '@박지훈', '보낸 글의 @박지훈 강조');

// 2) 반응
await actOn('배포 체크리스트', 'pjt-rx-pick');
ok(await ev(`!!${row('배포 체크리스트')}.querySelector('.rx-pick')`), '😊 → 반응 고르기 7종');
await actOn('배포 체크리스트', 'pjt-rx', '[data-e="👍"]');
let rx = await ev(`[...${row('배포 체크리스트')}.querySelectorAll('.rx')].map(b=>b.className+':'+b.innerText.replace(/\\s+/g,''))`);
ok(rx.length === 1 && rx[0].includes('on') && rx[0].includes('👍1'), `👍 반응 1 · 내 반응 표시 (${rx})`);

// 3) 답글 스레드
await actOn('배포 체크리스트', 'pjt-re-open');
ok(await ev(`!!document.querySelector('.re-sheet') && document.querySelector('.re-root').innerText.includes('배포 체크리스트')`), '💬 답글 → 오른쪽 답글 창(원글 위)');
await setv('#re-inp', 'DB 백업 항목도 넣었어요');
await click('[data-act="pjt-re-send"]'); await sleep(500);
ok(await ev(`[...document.querySelectorAll('#re-body .mrow .bubble')].some(b=>b.innerText.includes('DB 백업 항목'))`) && await ev(`document.getElementById('re-inp').value`) === '', '답글 보내기 → 답글 창에 보이고 입력칸 비움');
await setv('#re-inp', '모두 확인 부탁해요 공지');
await setv('#re-also', true, 'change');
await click('[data-act="pjt-re-send"]'); await sleep(500);
await click('.re-sheet [data-act="pjt-re-x"]');
ok(!(await ev(`!!${row('DB 백업 항목')}`)), '답글은 대화 흐름에 나오지 않음');
ok(await ev(`${row('배포 체크리스트')}.querySelector('.re-line')?.innerText.includes('답글 2개')`), `원글 아래 '답글 2개 · 마지막 시각'`);
ok(await ev(`!!${row('모두 확인 부탁해요')}?.querySelector('.re-quote')`), '[# 스레드에도 보내기] 답글은 흐름에도(↳ 답글 · 원문)');
await shot('chat-flow');

// 4) 수정
await actOn('배포 체크리스트', 'pjt-edit');
ok(await ev(`!!document.getElementById('pjt-edit-inp')`), '✏️ 수정 → 말풍선 자리에 편집칸');
await setv('#pjt-edit-inp', '배포 체크리스트 v2 @박지훈 확인 부탁드립니다');
await click('[data-act="pjt-edit-save"]');
ok(await ev(`${row('배포 체크리스트 v2')}?.querySelector('.edited')?.textContent`) === '(수정됨)', '저장 → 고친 글 + (수정됨)');

// 5) 고정
await actOn('배포 체크리스트 v2', 'pjt-pin');
ok(await ev(`!!${row('배포 체크리스트 v2')}.querySelector('.pin-tag')`) && (await ev(`document.querySelector('[data-act="pjt-pins"]').innerText`)).includes('1'), '📌 고정 → 고정 표시 · 머리 줄 📌1');
await click('[data-act="pjt-pins"]');
ok(await ev(`document.querySelector('.sheet .hits')?.innerText.includes('배포 체크리스트 v2')`), '📌 → 고정된 메시지 목록');
await click('.sheet .hit[data-act="pjt-go"]'); await sleep(200);
ok(await ev(`!!document.querySelector('#pjt-chat .hit-flash')`), '목록에서 누르면 그 글로 이동·깜빡임');

// 6) 검색(답글까지)
await click('[data-act="pjt-search"]');
await setv('#pjt-q', '백업');
await click('[data-act="pjt-search-go"]');
ok(await ev(`document.querySelector('.sheet .hits')?.innerText.includes('DB 백업 항목')`) && await ev(`!!document.querySelector('.sheet .hits mark')`), '🔍 검색: 답글도 찾고 찾은 말 강조');
await click('.sheet .hit[data-act="pjt-go"]'); await sleep(300);
ok(await ev(`!!document.querySelector('.re-sheet') && !!document.querySelector('#re-body .hit-flash')`), '답글을 누르면 답글 창이 열리고 그 답글로');
await click('.re-sheet [data-act="pjt-re-x"]');

// 7) 삭제
await say('지울 글입니다');
await actOn('지울 글입니다', 'pjt-del'); await yes();
ok(await ev(`[...document.querySelectorAll('#pjt-chat .bubble.del')].some(b=>b.innerText==='삭제된 메시지입니다.')`) && !(await ev(`!!${row('지울 글입니다')}`)), '🗑 삭제(확인창) → 자리만 남김');

// 8) 남의 글에 답글 · 서브 스레드에 멘션 (박지훈에게 알림용)
await actOn('어제 배포 이후 주문 API', 'pjt-re-open');
await setv('#re-inp', '에러율은 0.2% 로 평소 수준입니다');
await click('[data-act="pjt-re-send"]'); await sleep(400);
await click('.re-sheet [data-act="pjt-re-x"]');
await click('.th-bar [data-act="pjt-th"][data-id="t1"]');
await say('@박지훈 커넥션 풀 설정 공유 부탁드려요');

// 9) 스레드 설정: 이름·주제·보관
await say('/스레드 QA 일정');
ok(await ev(`!!document.querySelector('.th-bar [data-act="pjt-ts"]')`), 'PM: 스레드 설정(⚙)');
await click('.th-bar [data-act="pjt-ts"]');
await setv('#ts-name', 'QA·릴리스'); await setv('#ts-topic', '12월 릴리스 QA 일정·이슈');
await click('[data-act="pjt-ts-save"]');
ok(await ev(`document.querySelector('.th-bub.on')?.innerText.includes('QA·릴리스') && document.querySelector('.th-topic')?.innerText.includes('12월 릴리스 QA')`), '이름 변경·주제 → 버블 이름과 주제 줄');
await click('.th-bar [data-act="pjt-ts"]');
await click('[data-act="pjt-ts-arch"]'); await yes();
ok(await ev(`document.querySelector('.th-bub.on')?.innerText.startsWith('🗄') && document.querySelector('.m-foot').innerText.includes('보관된 스레드')`) && !(await ev(`!!document.getElementById('pjt-inp')`)), '보관 → 🗄 표시 · 입력창 대신 읽기 전용 안내');
await click('.th-bar [data-act="pjt-th"][data-id="main"]');
ok(!(await ev(`[...document.querySelectorAll('.th-bar .th-bub')].some(b=>b.innerText.includes('QA·릴리스'))`)) && (await ev(`document.querySelector('.m-left').innerText`)).includes('보관된 스레드'), '보관한 스레드는 버블 줄에서 빠지고 왼쪽 [보관된 스레드]로');
await shot('chat-main');

// 10) 박지훈: @멘션 표시 · 새 답글 · 새 글 구분선
await login('u_jh'); await enter();
const at = await ev(`[...document.querySelectorAll('.th-bar .th-bub')].find(b=>b.dataset.id==='t1')?.querySelector('.th-n.at')?.textContent`);
ok(at === '@1', `나를 부른 글이 있는 스레드 버블에 @1 (${at})`);
ok(await ev(`document.querySelector('[data-act="pjt-mine"] .th-n')?.textContent`) === '1', '💬 내 답글: 내 글에 새 답글 1');
ok(await ev(`!!document.querySelector('#pjt-chat .new-line')`) && await ev(`document.querySelector('#pjt-chat .new-line').nextElementSibling?.innerText.includes('배포 체크리스트')`), `'여기부터 새 글' 줄이 안 읽은 첫 글 위에`);
ok(await ev(`${row('배포 체크리스트 v2')}?.querySelector('.bubble.ment-me') && ${row('배포 체크리스트 v2')}.querySelector('.ment.me')`), '나를 부른 글은 노란 띠 · 내 이름 강조');
ok(await ev(`${row('어제 배포 이후')}.querySelector('.re-line.new')?.innerText.includes('새 답글')`), '내 글 아래 [답글 1개 · 새 답글]');
await click('[data-act="pjt-mine"]');
ok(await ev(`document.querySelector('.sheet .hit.new')?.innerText.includes('어제 배포 이후')`), '💬 → 내 답글 스레드 목록(새 답글 강조)');
await click('.sheet .hit.new');
ok(await ev(`document.querySelector('#re-body')?.innerText.includes('에러율은 0.2%')`), '목록에서 열면 답글 창');
await click('.re-sheet [data-act="pjt-re-x"]');
ok(!(await ev(`!!document.querySelector('[data-act="pjt-mine"] .th-n')`)) && !(await ev(`!!${row('어제 배포 이후')}.querySelector('.re-line.new')`)), '열어 본 뒤 새 답글 표시 사라짐');
await actOn('배포 체크리스트 v2', 'pjt-rx', '[data-e="👍"]');
rx = await ev(`${row('배포 체크리스트 v2')}.querySelector('.rx').innerText.replace(/\\s+/g,'')`);
ok(rx === '👍2', `다른 사람이 같은 반응 → 👍2 (${rx})`);
ok(!(await ev(`!!${row('배포 체크리스트 v2')}.querySelector('[data-act="pjt-edit"]')`)), '남의 글에는 수정·삭제 없음');

// 11) 375px: 도구 줄·답글 창이 화면 안
await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 2, mobile: true }); await sleep(600);
const mob = await ev(`(()=>{const t=document.querySelector('.th-tools').getBoundingClientRect(); return {tools: t.right <= innerWidth + 1 && t.width > 0, over: document.documentElement.scrollWidth > innerWidth + 1};})()`);
ok(mob.tools && !mob.over, `375px: 🔍📌💬 도구가 화면 안, 가로 넘침 없음 (${JSON.stringify(mob)})`);
await actOn('배포 체크리스트 v2', 'pjt-re-open');
const rs = await ev(`(()=>{const s=document.querySelector('.re-sheet').getBoundingClientRect(), i=document.getElementById('re-inp').getBoundingClientRect(); return {full: Math.round(s.width) >= 374, inp: i.bottom <= innerHeight + 1};})()`);
ok(rs.full && rs.inp, `375px 답글 창: 화면 전체 폭, 입력칸 보임 (${JSON.stringify(rs)})`);
if (SHOTS) { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(SHOTS, 'chat-reply-375.png'), Buffer.from(r.result.data, 'base64')); }
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(300);

ok(errors.length === 0, '스크립트 오류 없음 ' + errors.join(' / '));
console.log(`\n${n}개 확인`);
await send('Browser.close').catch(() => { }); proc.kill();
process.exit(process.exitCode || 0);
