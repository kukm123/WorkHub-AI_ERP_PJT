// my AI 맞춤 대시보드 점검(실제 Edge, AI 없음 = 규칙으로 구성): 요청 구분, 본인 데이터, 기간 전환, 표, 다시 열기, PC·휴대폰 배치.
// 사용: 키를 비운 개발 서버(DEV_MODE=1, 새 데이터, DEV_CLOCK=2026-11-27T09:00:00+09:00)를 띄운 뒤
//   node frontend/tests/e2e_dash.mjs http://localhost:8000/ [스크린샷 폴더]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL_ = process.argv[2] || 'http://localhost:8000/';
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9389;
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
const api = (path, method = 'GET', uid = null, body = null) => ev(`(async()=>{let tk=localStorage.getItem('wh_token'); const uid=${JSON.stringify(uid)}, body=${JSON.stringify(body)};
  if(uid) tk=(await (await fetch('/auth/dev-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid})})).json()).token;
  return (await fetch(${JSON.stringify(path)},{method:'${method}',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tk},...(body?{body:JSON.stringify(body)}:{})})).json()})()`);
const until = async (x, ms = 20000) => { for (let t = 0; t < ms; t += 250) { if (await ev(x).catch(() => false)) return true; await sleep(250); } return false; };

const KPIS = `[...document.querySelectorAll('.dash-kpi')].map(e => e.innerText.replace(/\\s+/g, ' ')).join(' | ')`;
const TOP = `[...document.querySelectorAll('.dash-card h3')].map(e => e.firstChild.textContent).join(',')`;
const READY = `!!document.querySelector('.dash-kpi') && !document.querySelector('.dash-body.dim')`;
const wide = () => ev(`(()=>{const v=document.querySelector('.dash-view').getBoundingClientRect(), b=document.getElementById('dash-body'); const out=[...b.querySelectorAll('.dash-card,.dash-kpi,.dash-kpi b,.dash-list li,.hb')].filter(e=>e.getBoundingClientRect().right>v.right+1||e.scrollWidth>e.clientWidth+1&&e.matches('.dash-kpi,.dash-list li,.hb')).length; return b.scrollWidth<=b.clientWidth && v.left>=0 && v.right<=innerWidth && !out})()`);
const size = async (w, h, mobile) => { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }); await sleep(500); };
const click = async x => { await ev(`document.querySelector(${JSON.stringify(x)}).click()`); await sleep(500); };

try {
  await send('Runtime.enable'); await send('Page.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await size(1500, 1000, false);
  await send('Page.navigate', { url: URL_ });
  const btn = `document.querySelector('[data-act="login"][data-uid="u_me"]')`;
  await until('!!' + btn); await ev(btn + '.click()'); await until(`!!document.getElementById('inp')`); await sleep(2000);

  const w = await ev(`import('/js/chat/dash.js').then(m => [
    '일정 데이터를 조회해서 현황 분석해 줘', '대시보드 만들어줘', '이번 달 근태랑 PJT 데이터 분석', '내 경비 그래프로 보여줘', '/대시보드 이번 주', '투두랑 일정 한눈에 보여줘',
    '팀별 근태 대시보드', '박지훈 과장 근태 대시보드', '엑셀로 대시보드 만드는 방법', '환율 차트 보여줘', '이번 주 근무 기록', '내일 14시 미팅 일정 등록', '부서별 평균 근무시간 차트'].map(m.wants))`);
  ok(JSON.stringify(w) === JSON.stringify([true, true, true, true, true, true, false, false, false, false, false, false, false]), '본인 현황·분석 요청만 대시보드로, 조직·타인·방법 질문은 기존 답으로 ' + JSON.stringify(w));

  await api('/todos', 'POST', null, { title: '아주 긴 제목의 투두도 화면을 넘치지 않고 줄을 바꿔 보여야 합니다 회의록 정리', due: '2026-11-20' });
  await api('/calendar/events', 'POST', null, { events: [{ date: '2026-11-30', time: '14:00', title: '고객사 미팅', kind: '고객미팅' }, { date: '2026-11-30', time: '16:00', title: '팀 회의', kind: '사내미팅' }] });
  await api('/leaves', 'POST', null, { date: '2026-11-30', type: '연차' });
  await api('/ot-requests', 'POST', null, { date: '2026-11-27', start: '19:00', end: '21:00', reason: '배포 작업' });
  await api('/todos', 'POST', 'u_jh', { title: '남의투두', due: '2026-11-27' });

  await say('이번 달 현황 분석해서 대시보드 만들어줘', 300);
  ok(await until(READY), '요청하면 모달이 바로 열림');
  const all = await ev(KPIS); console.log(all);
  ok(await ev(TOP) === '근태,휴가,연장,일정,투두,PJT,경비', '주제를 말하지 않으면 본인 데이터 전부');
  ok(/연장 신청 2시간/.test(all) && /일정 2건/.test(all) && /기한 지남 1건/.test(all), '방금 등록한 것까지 숫자에 반영');
  ok(!(await ev(`document.querySelector('.dash-view').innerText`)).includes('남의투두'), '다른 사람 것은 없음');
  const wk = await ev(`document.querySelectorAll('.dc').length`);
  ok(wk === 2 && await ev(`!!document.querySelector('.dc-p u')`), '이번 달은 주별 막대와 소정 선 ' + wk);
  ok(await wide(), 'PC: 넘침 없음'); await shot('pc');
  await ev(`document.querySelector('.dc:last-child').focus()`); ok(await ev(`getComputedStyle(document.querySelector('.dc:last-child'),'::after').content.includes('시간')`), '막대에 초점을 두면 값 안내');
  await click('[data-act="dash-table"]'); ok(await ev(`document.querySelectorAll('.d-attendance table tbody tr').length`) === wk && !await ev(`!!document.querySelector('.dc')`), '표로 보기'); ok(await wide(), 'PC 표: 넘침 없음'); await click('[data-act="dash-table"]');

  await click('[data-p="week"]'); await until(READY);
  ok(await ev(`document.querySelectorAll('.dc').length`) === 5 && /이번 주/.test(await ev(`document.querySelector('.dash-view .sheet-head').innerText`)), '기간 전환: 이번 주는 날짜별(월~금)'); await shot('pc-week');
  await click('[data-p="quarter"]'); await until(READY); ok(await wide() && await ev(`document.querySelectorAll('.dc').length`) >= wk, '최근 3개월'); await shot('pc-quarter');
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(400);
  ok(!await ev(`!!document.querySelector('.dash-view')`), 'Esc 로 닫힘');
  ok(await ev(`!!document.querySelector('[data-act="dash-open"]')`), '대화에 [대시보드 열기] 카드가 남음');

  await api('/todos', 'POST', null, { title: '새 투두', due: '2026-11-27' });
  await click('[data-act="dash-open"]'); await until(READY);
  ok(/남은 투두 4건/.test(await ev(KPIS)), '다시 열면 최신 데이터'); await click('#dash-x');

  await say('이번 주 일정이랑 투두만 현황 분석', 300); await until(READY);
  ok(await ev(TOP) === '일정,투두', '말한 주제만 골라 보여 줌'); await click('#dash-x');

  // v5.1 요청에 따라 형태·디자인·분석이 바뀜(키 없는 서버라 문장의 모양 말로 고름. AI 가 고르는 경로는 test_my_dash.py)
  await say('이번 달 근태 추이를 지난달과 비교해서 파란색으로 대시보드', 300); await until(READY);
  ok(await ev(`document.querySelectorAll('.d-attendance .dash-ln .lp').length`) === wk && !await ev(`!!document.querySelector('.dc')`), '"추이" → 막대 대신 추이 선(점 ' + wk + '개)');
  ok(await ev(`!!document.querySelector('.dash-view.acc-blue') && getComputedStyle(document.querySelector('.ln-l')).stroke === 'rgb(35, 112, 205)'`), '"파란색" → 강조색 파랑');
  ok(/지난 기간/.test(await ev(KPIS)) && /지난 기간 비교/.test(await ev(`document.querySelector('.dash-view .sheet-head').innerText`)), '"지난달과 비교" → 이번 달 기준으로 지난 기간 숫자와 증감 표시');
  ok(/앱 사용 전이라 기록 없음/.test(await ev(KPIS)) && /지난 기간 0h · ▲ 2h/.test(await ev(KPIS)), '첫 기록 전 달은 0시간이 아니라 "기록 없음", 연장은 증감 표시');
  ok(await wide(), '추이 선: 넘침 없음'); await shot('shape-line');
  await ev(`document.querySelector('.lp').focus()`); ok(await ev(`getComputedStyle(document.querySelector('.lp'),'::after').content.includes('시간')`), '추이 점에 초점을 두면 값 안내');
  await click('[data-p="week"]'); await until(READY);
  ok(await ev(`document.querySelectorAll('.lp').length`) === 5 && await ev(`!!document.querySelector('.dash-view.acc-blue')`), '기간을 바꿔도 모양(선·색·비교)은 그대로'); await click('#dash-x');

  await say('내 일정이랑 경비 비중 한눈에 대시보드', 300); await until(READY);
  ok(await ev(`!!document.querySelector('.dash-view.lay-compact .d-schedule .dash-dn')`) && await ev(`document.querySelectorAll('.d-schedule .dn-lg li').length`) === 2, '"비중" → 일정 종류 구성비 도넛(범례에 이름·건수·비율)');
  ok(await ev(`[...document.querySelectorAll('.dash-card')].every(e => e.classList.contains('sz-s'))`), '"한눈에" → 숫자 위주 배치(작은 블록)');
  ok(/50%/.test(await ev(`document.querySelector('.d-schedule .dn-lg').innerText`)), '구성비는 글자로도 보임'); ok(await wide(), '도넛: 넘침 없음'); await shot('shape-donut');
  await size(360, 740, true); await sleep(300); ok(await wide(), '360px 도넛: 넘침 없음'); await shot('m-donut'); await size(1500, 1000, false); await click('#dash-x');

  await say('PJT 위주로 보고서처럼 대시보드', 300); await until(READY);
  ok(await ev(`!!document.querySelector('.dash-view.lay-report') && [...document.querySelectorAll('.dash-card')].every(e => e.classList.contains('sz-l'))`), '"보고서처럼" → 한 줄씩 보고서형'); await shot('shape-report'); await click('#dash-x');

  await say('이번 주 투두 표로 대시보드', 300); await until(READY);
  ok(await ev(`!!document.querySelector('.d-todo table')`), '"표로" → 표'); await click('#dash-x');
  ok(/투두 · 표/.test(await ev(`[...document.querySelectorAll('[data-act="dash-open"]')].pop().closest('.card').innerText`)), '대화 카드에 고른 모양 표시');

  for (const [w0, h] of [[360, 740], [820, 1100]]) {
    await size(w0, h, true); await ev(`document.querySelector('[data-act="dash-open"]').click()`); await until(READY); await sleep(400);
    ok(await wide(), `${w0}px: 넘침 없음`);
    if (w0 === 360) {
      const r = await ev(`(()=>{const v=document.querySelector('.dash-view').getBoundingClientRect(); return [v.width, v.height, new Set([...document.querySelectorAll('.dash-card')].map(e=>Math.round(e.getBoundingClientRect().left))).size]})()`);
      ok(r[0] === 360 && r[1] === 740 && r[2] === 1, '휴대폰: 전체 화면 한 줄 배치 ' + r);
      await shot('m1'); await ev(`document.getElementById('dash-body').scrollTop=700`); await shot('m2'); await ev(`document.getElementById('dash-body').scrollTop=9999`); await shot('m3');
      const t0 = await ev(`document.getElementById('dash-body').scrollTop`); await ev(`globalThis.dispatchEvent(new Event('wh:render'))`); await sleep(400);
      ok(t0 > 0 && await ev(`document.getElementById('dash-body').scrollTop`) === t0, '뒤 화면이 새로 그려져도 스크롤 유지');
      await click('[data-act="dash-table"]'); ok(await wide(), '휴대폰 표: 넘침 없음'); await click('[data-act="dash-table"]');
    } else await shot('tablet');
    await click('#dash-x');
  }
  await size(1500, 1000, false); await shot('chips');

  for (const [w1, m1] of [[1500, false], [1280, false], [1024, false], [820, true], [360, true]]) {
    await size(w1, 900, m1);
    const r = await ev(`(()=>{const h=document.querySelector('.m-center .m-head'), c=document.querySelector('.m-chips'), t=h.querySelector('.m-title'); return [h.scrollWidth<=h.clientWidth+1, c.scrollWidth<=c.clientWidth+1, t.scrollWidth<=t.clientWidth+1, h.clientWidth, getComputedStyle(document.querySelector('.m-dash')).display!=='none']})()`);
    ok(r[0] && r[2] && r[4] === w1 > 760, `${w1}px: 대화창 위 버튼이 넘치지 않음(휴대폰은 더보기로) ${r}`);
    await shot('head' + w1);
  }
  await click('[data-menu="more"]'); ok(await ev(`!!document.querySelector('.m-chip-sub [data-say="/대시보드"]')`), '휴대폰: 더보기에 내 대시보드'); await click('[data-menu="more"]');
  await size(1500, 1000, false);

  // AI 해설: 허용한 사람만. AI 응답은 가짜로 바꿔 화면만 본다(서버 쪽은 test_my_dash.py)
  await api('/me/ai-share', 'POST', null, { on: true });
  await ev(`(()=>{const f=globalThis.fetch; globalThis.fetch=(u,o)=>String(u).includes('/me/dashboard/insight')?Promise.resolve(new Response(JSON.stringify({lines:['기한이 지난 투두가 1건 있습니다.','<b>연차 신청 1건이 승인 대기 중입니다.</b>'],why:'',by:'테스트 AI로 집계 숫자와 PJT 이름만 보냈습니다.'}),{status:200,headers:{'Content-Type':'application/json'}})):f(u,o)})()`);
  await click('.m-dash');
  ok(await until(`document.querySelectorAll('.dash-ai li').length === 2`) && !await ev(`!!document.querySelector('.dash-ai li b')`), '허용한 사람은 만들 때 AI 해설이 함께 나옴(태그는 글자로)'); await shot('insight');
  await click('[data-p="week"]'); await until(READY); ok(await ev(`!!document.getElementById('dash-aib')`), '기간을 바꾸면 해설은 버튼으로(사용량 절약)');
  await click('#dash-aib'); ok(await until(`document.querySelectorAll('.dash-ai li').length === 2`), '버튼으로 해설 받기'); await click('#dash-x');

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await click('[data-act="dash-open"]'); await until(READY); await shot('dark');
  await click('.dash-foot [data-id="att"]'); ok(await until(`!document.querySelector('.dash-view') && !document.getElementById('inp')`), '캘린더/근태로 이동');
  await ev(`document.querySelector('#nav [data-id="my"]').click()`); await until(`!!document.getElementById('inp')`); await sleep(800);
  ok(!await ev(`!!document.querySelector('.dash-view')`) && await ev(`!!document.querySelector('[data-act="dash-open"]')`), '돌아오면 모달은 닫혀 있고 카드는 그대로');
  ok(!errors.length, '화면 오류 없음 ' + errors.slice(0, 3).join(' / '));
} catch (e) { ok(false, '중단: ' + e.message); }
console.log(`${n}개 확인`);
ws.close(); proc.kill(); process.exit(process.exitCode || 0);
