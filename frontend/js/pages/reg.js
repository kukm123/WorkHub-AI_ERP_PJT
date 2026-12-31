/**
 * PJT등록: 프로젝트 정보·투입 인력·구매/매입품 계획·외주비·기타비용 → 총액·예산 배분 자동 산정 → 예산 결의서 미리보기 → 상신.
 * - 투입 인력 역할: PM·PL 은 고르고, 그 외는 직접 적는다(예: 백엔드 개발, QA, 구매 담당). PM 은 한 명. 기안자는 기본 PM.
 *   권한은 역할 글을 그룹(PM·PL·구매(역할에 '구매' 포함)·구성원)으로 묶어 적용한다.
 * - 단계 방식: 정성형(n단계, 단계마다 명칭 직접 기재 · SI/앱/유지보수는 예시 채우기) / 정량형(지표·목표치·단위, 실적을 숫자로 입력).
 * - 총액 = (인건비 + 매입 합계 + 외주비 + 기타비용) / 0.88. 제경비는 총액의 12%(원 단위 반올림). 비율은 금액에서 계산한다.
 * - v5.6 총비용(총 PJT 투입 비용, 내부 인건비 포함)과 실제 집행 비용(총비용 − 내부 인건비, 제경비 포함)을 같이 보여 준다.
 *   금액 입력칸(외주비·기타비용·구매 단가)은 입력하는 대로 천 단위 쉼표를 넣고, 저장 값은 원 단위 정수다.
 * - 구매/매입품(주요 장비·품목)은 재료/장비비로 합산되고, 발주와 연결되어 완료 결산에 계획 대비 실제로 나온다.
 * 결재선(기안 → 팀장 검토 → 재무 결재)은 서버가 정하고, 최종 승인되면 프로젝트 방이 자동으로 열린다.
 * 구현 시점: Phase 5
 */
import { S } from '../core/state.js';
import { esc } from '../core/util.js';
import { get, post } from '../core/api.js';
import { toast } from '../core/toast.js';
import { cashText, commaInput as moneyInput, docAct, docHtml, inboxTable, mmText, won as wonT } from '../modal/approval-doc.js';
import { closeAll, lineAct, lineHtml, pickerAct, pickerHtml, pickerInput, previewLine, previewNotify, toggleBtn } from '../modal/org-picker.js';

const TPL = { SI: ['착수', '설계', '개발', '테스트', '종료'], APP: ['기획', '디자인', '개발', 'QA', '출시'], OPS: ['접수', '분석', '조치', '검수', '종료'] };
const TPL_NAME = { SI: 'SI 구축', APP: '앱 개발', OPS: '유지보수' };
const ST_MIN = 2, ST_MAX = 10, ST_NAME_MAX = 20;
/** 단계 방식: 정성형(n단계·단계 명칭 직접 기재, 단계 전환으로 진행) / 정량형(지표·목표치·단위, 실적 수치 입력) */
const blankStage = () => ({ type: 'qual', names: [...TPL.SI], metric: '', target: '', unit: '' });
const fmtN = v => (+v).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
const stageLabel = st => (st.type === 'qual' ? `정성형 ${st.names.length}단계 · ${st.names.map(n => n.trim() || '(미입력)').join(' → ')}`
  : `정량형 · ${st.metric.trim() || '(지표 미입력)'} 목표 ${st.target === '' ? '-' : fmtN(st.target)}${st.unit.trim()}`);
function stageErrors(st) {
  if (st.type === 'qual') {
    const bad = st.names.findIndex(n => !n.trim() || n.trim().length > ST_NAME_MAX);
    return bad >= 0 ? [`${bad + 1}단계 명칭을 입력하세요(${ST_NAME_MAX}자 이내).`] : [];
  }
  const e = [];
  if (!st.metric.trim()) e.push('정량형 지표명을 입력하세요(예: 구축 진척률, 현장 설치 대수).');
  if (!(+st.target > 0)) e.push('정량형 목표치는 0보다 큰 숫자로 입력하세요.');
  return e;
}
const ITEMS = [['labor', '인건비', '투입 인력'], ['out', '외주비', '입력'], ['mat', '재료/장비비', '구매 계획'], ['etc', '기타비용', '입력'], ['ovh', '제경비', '총액의 12%']];
const ROLE_MAX = 20;
const workText = w => w.mode === '상주' ? `상주 · 근무지 ${w.site.trim() || '(미입력)'}` : w.mode === '비상주' ? `비상주 · ${w.remote ? '원격 가능' : '원격 불가(방문 근무)'}` : '미지정';
const blank = () => ({ work: { mode: '미지정', site: '', remote: false }, kind: '', name: '', client: '', months: 6, start: '', stage: blankStage(), outCost: 0, etcCost: 0, people: {}, purchases: [] });
let f = blank(), people = [], orgs = [], suggest = null, box = { mine: [], todo: [], done: [] }, clients = [], kinds = [], sent = null, tab = 'todo', open = null;

export function reset() { f = blank(); sent = null; tab = 'todo'; open = null; closeAll(); }

export async function load() {
  [people, orgs, suggest, box] = await Promise.all([get('/projects/people'), get('/projects/orgs'), get('/approvals/line'), get('/approvals')]);
  if (!f.line) f.line = { approvers: suggest.approvers.map(x => x.uid), notify: suggest.notify.map(x => x.uid) };   // 추천 결재선으로 시작(조직도에서 변경)
  try { clients = await get('/projects/clients'); } catch { clients = []; }
  try { kinds = await get('/projects/kinds'); } catch { kinds = []; }
  if (!f.people[S.user.id]) f.people[S.user.id] = { on: true, kind: 'PM', text: '' };      // 기안자는 기본 PM
  if (sent) sent = [...box.mine, ...box.todo, ...box.done, ...(box.notify || [])].find(x => x.id === sent.id) || sent;
  if (!box.todo.length && tab === 'todo') tab = 'mine';
}

const roleOf = x => (x.kind === 'etc' ? (x.text || '').trim() : x.kind);
const nameOf = uid => people.find(p => p.id === uid)?.name || (uid === S.user.id ? S.user.name : uid);
const defRate = role => (role === 'PM' ? 50 : /구매/.test(role) ? 20 : 100);          // 투입율 기본값(%)
const rateOf = x => (x.rate === undefined || x.rate === '' ? defRate(roleOf(x)) : +x.rate);
const chosen = () => Object.entries(f.people).filter(([, x]) => x.on).map(([uid, x]) => ({ uid, role: roleOf(x), rate: rateOf(x) / 100 }));
const person = uid => people.find(p => p.id === uid) || {};
/** 인건비 산정: 기준 월 투입금(설정) × 투입율 × 기간 */
const laborRows = () => chosen().map(x => { const p = person(x.uid), mm = x.rate * (+f.months || 0); return { ...x, p, mm, cost: Math.round((p.monthly || 0) * mm) }; });
const won0 = n => Math.max(0, Math.trunc(+n) || 0);
/** 금액 입력칸 표시: 200000 → '200,000' (빈 값은 빈칸) */
const moneyVal = v => (v === '' || v == null ? '' : won0(v).toLocaleString('ko-KR'));
/** 총액 = 직접비 / 0.88 (제경비 12%). 서버 compose 와 같은 정수 나눗셈. */
const compose = () => {
  const labor = laborRows().reduce((s, r) => s + r.cost, 0);
  const mat = f.purchases.reduce((s, x) => s + won0(x.qty) * won0(x.price), 0);
  const out = won0(f.outCost), etc = won0(f.etcCost);
  const direct = labor + mat + out + etc;
  const total = direct === 0 ? 0 : Math.floor((direct * 100 + 44) / 88);
  const amounts = { labor, out, mat, etc, ovh: total - direct };
  const pct = k => (total ? Math.round(amounts[k] / total * 1000) / 10 : 0);
  return { total, amounts, pct };
};
const planTotal = () => f.purchases.reduce((s, x) => s + won0(x.qty) * won0(x.price), 0);

function errors() {
  const e = [];
  if (!f.kind) e.push('프로젝트 구분을 고르세요.');
  else if (kinds.length && !kinds.includes(f.kind)) e.push(`프로젝트 구분 '${f.kind}'은(는) 지금 목록에 없습니다. 다시 고르세요.`);
  if (!f.name.trim()) e.push('프로젝트명을 입력하세요.');
  if (f.work.mode === '상주' && !f.work.site.trim()) e.push('상주 프로젝트는 근무지를 적으세요.');
  if (!(f.months >= 1 && f.months <= 60)) e.push('기간은 1~60개월로 입력하세요.');
  if (won0(f.outCost) > 1e12) e.push('외주비는 1조 원 이하로 입력하세요.');
  if (won0(f.etcCost) > 1e12) e.push('기타비용은 1조 원 이하로 입력하세요.');
  if (compose().total < 1) e.push('총 투입 비용이 0원입니다. 인력 인건비·구매 계획·외주비·기타비용 중 하나 이상을 넣으세요.');
  if (!f.line?.approvers.length && S.user?.role !== 'owner') e.push('결재선: 결재자를 한 명 이상 지정하세요.');   // 수퍼관리자는 결재자 없이 단독 확정(v4.67)
  e.push(...stageErrors(f.stage));
  const c = chosen();
  if (!c.some(x => x.uid !== S.user.id) && S.user?.role !== 'owner') e.push('투입 인력을 한 명 이상 선택하세요.');   // 수퍼관리자는 혼자(PM) 등록 가능(v4.67)
  const noRole = c.find(x => !x.role);
  if (noRole) e.push(`${nameOf(noRole.uid)}: 역할을 직접 적어 주세요.`);
  const badRate = c.find(x => !(x.rate >= 0.05 && x.rate <= 1));
  if (badRate) e.push(`${nameOf(badRate.uid)}: 투입율은 5~100% 사이로 입력하세요.`);
  const long = c.find(x => x.role.length > ROLE_MAX);
  if (long) e.push(`${nameOf(long.uid)}: 역할은 ${ROLE_MAX}자까지 적을 수 있습니다.`);
  const pm = c.filter(x => x.role === 'PM').length;
  if (pm !== 1) e.push(pm ? 'PM은 한 명만 지정하세요.' : 'PM을 한 명 지정하세요.');
  f.purchases.forEach((x, i) => {
    if (!x.item.trim()) e.push(`구매 계획 ${i + 1}번: 품목명을 입력하세요.`);
    if (!(+x.qty >= 1) || !(+x.price >= 1)) e.push(`구매 계획 ${i + 1}번: 수량·단가를 입력하세요.`);
  });
  return e;
}

function pctLabel(v) {
  const n = Math.round(v * 10) / 10;
  return (Number.isInteger(n) ? String(n) : n.toFixed(1)) + '%';
}
function splitInner() {
  const c = compose(), won = n => (+n || 0).toLocaleString('ko-KR') + '원';
  const rows = ITEMS.map(([k, n, src]) => `<div class="row small" style="justify-content:space-between;gap:.6rem"><span>${n} <span class="muted">${src}${k === 'ovh' ? ' · 고정' : ''}</span></span><span class="tabular nw"><b>${pctLabel(c.pct(k))}</b> · ${won(c.amounts[k])}</span></div>`).join('');
  return `${rows}<div class="row small mt" style="justify-content:space-between"><b>총 PJT 투입 비용</b><b class="tabular" id="reg-total">${won(c.total)}</b></div>
    <div class="small muted">총비용 · 내부 인건비 ${won(c.amounts.labor)} 포함</div>
    <div class="row small mt" style="justify-content:space-between"><b>실제 집행 비용</b><b class="tabular" id="reg-cash">${won(c.total - c.amounts.labor)}</b></div>
    <div class="small muted">총비용 − 내부 인건비 · 외주비·재료/장비비·기타비용·제경비 포함</div>`;
}
function splitTable() {
  return `<div id="reg-split" class="mb">${splitInner()}</div>`;
}
function draftDoc() {
  const c = compose(), pb = planTotal(), crew = chosen();
  const won = n => (+n || 0).toLocaleString('ko-KR') + '원';
  return {
    kind: 'reg', status: '작성 중', no: '', drafter_name: S.user.name, line: previewLine(f.line || { approvers: [], notify: [] }, people, S.user.id, S.user.name), notify: previewNotify(f.line || { approvers: [], notify: [] }, people),
    fields: [['사업명', `${f.kind ? `[${f.kind}] ` : ''}${f.name || '(미입력)'}`], ['고객사', f.client || '(미정)'], ['사업 기간', `${f.start || '결재 승인일'}부터 ${f.months}개월`], ...(f.work.mode !== '미지정' ? [['근무 형태', workText(f.work)]] : []), ['결의 금액', won(c.total)], ['실제 집행 비용', cashText(c.total, c.amounts.labor)],
      ['단계 구성', stageLabel(f.stage)], ['투입 인력', crew.map(x => `${nameOf(x.uid)}(${x.role || '역할 미기재'} ${Math.round(x.rate * 100)}%)`).join(', ')],
      ['구매/매입품', f.purchases.length ? `${f.purchases.length}건 · ${won(pb)}` : '없음']],
    table: { title: '예산 배분(자동 산정) · 제경비 12% 고정', head: ['예산 항목', '비율', '배정 금액', '산출'], rows: ITEMS.map(([k, n, src]) => [n, pctLabel(c.pct(k)), won(c.amounts[k]), src]) },
    table2: f.purchases.length ? { title: '구매/매입품 계획(주요 장비·품목)', head: ['품목', '수량', '단가', '금액', '예산 항목'],
      rows: f.purchases.map(x => [x.item || '(미입력)', (+x.qty || 0).toLocaleString('ko-KR'), won(x.price), won(won0(x.qty) * won0(x.price)), '재료/장비비']) } : null,
    table3: laborTable(c.amounts.labor),
  };
}
function laborTable(alloc) {
  const rows = laborRows(), tot = rows.reduce((s, r) => s + r.cost, 0), won = n => (+n || 0).toLocaleString('ko-KR') + '원';
  return { title: `인건비 산정(기준 월 투입금 × 투입율 × ${f.months}개월) · 인건비 배정 ${won(alloc)}`,
    head: ['이름', '역할', '직급·등급', '기준 월 투입금', '투입율', 'M/M', '인건비'],
    rows: [...rows.map(r => [nameOf(r.uid), r.role || '-', `${r.p.rank || '-'} · ${r.p.grade || '-'}${r.p.unknown ? ' (미분류)' : ''}`, won(r.p.monthly), Math.round(r.rate * 100) + '%', mmText(r.mm), won(r.cost)]),
      ['합계', '', '', '', '', '', won(tot)]] };
}

function personRow(p, dis) {
  const me = p.id === S.user.id, x = f.people[p.id] || { on: false, kind: 'etc', text: '' };
  const off = dis || !x.on ? 'disabled' : '';
  return `<div class="ppl-row"><input type="checkbox" id="rp-${p.id}" data-regp="${p.id}" ${x.on ? 'checked' : ''} ${dis || (me ? 'disabled' : '')}>
    <label for="rp-${p.id}" class="grow small" style="min-width:0"><b>${esc(p.name)}</b>${me ? ' <span class="chip ok">기안자</span>' : ''} <span class="muted">${esc(p.rank)} · ${esc(p.org || '-')}</span></label>
    <select class="sel" data-regk="${p.id}" aria-label="${esc(p.name)} 역할 구분" ${off}>${[['PM', 'PM'], ['PL', 'PL'], ['etc', '직접 기재']].map(([v, n]) => `<option value="${v}" ${x.kind === v ? 'selected' : ''}>${n}</option>`).join('')}</select>
    ${x.kind === 'etc' ? `<input class="fld" style="width:9rem" id="rt-${p.id}" data-regt="${p.id}" maxlength="${ROLE_MAX}" placeholder="예: 백엔드 개발" aria-label="${esc(p.name)} 역할" value="${esc(x.text)}" ${off}>` : ''}
    <span class="row" style="flex-wrap:nowrap;gap:.2rem"><input class="fld" style="width:4.2rem" type="number" min="5" max="100" step="5" id="rr-${p.id}" data-regrate="${p.id}" aria-label="${esc(p.name)} 투입율(%)" value="${x.on ? rateOf(x) : ''}" ${off}><span class="small muted">%</span></span>
    <span class="small muted nw" title="기준 월 투입금(설정)">${esc(p.grade || '')}${p.unknown ? '(미분류)' : ''} ${p.monthly != null ? wonT(p.monthly) : ''}</span></div>`;
}

function stageForm(dis) {
  const st = f.stage;
  const kind = `<div class="row mb" role="radiogroup" aria-label="단계 방식">${[['qual', '정성형', '단계를 정하고 단계 전환으로 진행'], ['quant', '정량형', '목표 수치를 정하고 실적을 숫자로 입력']].map(([k, n, h]) =>
    `<label class="stage-kind ${st.type === k ? 'on' : ''}"><input type="radio" name="rg-stype" data-stype="${k}" ${st.type === k ? 'checked' : ''} ${dis}> <b>${n}</b> <span class="small muted">${h}</span></label>`).join('')}</div>`;
  const body = st.type === 'qual'
    ? `<div class="row mb"><label class="lbl" for="rg-stn" style="margin:0">단계 수</label><select id="rg-stn" class="sel" data-stn="1" ${dis}>${Array.from({ length: ST_MAX - ST_MIN + 1 }, (_, i) => i + ST_MIN).map(n => `<option ${st.names.length === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <span class="small muted">예시 채우기</span>${Object.keys(TPL).map(k => `<button class="btn tiny" data-act="reg-stage-preset" data-id="${k}" ${dis}>${TPL_NAME[k]}</button>`).join('')}</div>
      <div class="stage-names">${st.names.map((n, i) => `<label class="stage-name"><span class="small muted">${i + 1}단계</span><input class="fld" id="rg-stname-${i}" data-stname="${i}" maxlength="${ST_NAME_MAX}" placeholder="단계 명칭" aria-label="${i + 1}단계 명칭" value="${esc(n)}" ${dis}></label>`).join('')}</div>`
    : `<div class="grid2"><div><label class="lbl" for="rg-smet">지표명</label><input id="rg-smet" class="fld" data-sq="metric" maxlength="30" placeholder="예: 현장 설치 대수" value="${esc(st.metric)}" ${dis}></div>
        <div><label class="lbl" for="rg-stgt">목표치</label><input id="rg-stgt" class="fld" type="number" min="0" step="any" data-sq="target" value="${esc(st.target)}" ${dis}></div>
        <div><label class="lbl" for="rg-sunit">단위 <span class="muted">(선택)</span></label><input id="rg-sunit" class="fld" data-sq="unit" maxlength="10" placeholder="예: 대, 건, %" value="${esc(st.unit)}" ${dis}></div></div>
      <div class="small muted mt">개설 후 PJT수행에서 PM·PL·구성원이 실적(누적 수치)을 입력합니다. 완료 조건은 '실적 ≥ 목표'입니다.</div>`;
  return `<div class="lbl">단계 방식</div>${kind}${body}<div class="mb"></div>`;
}

function laborChip() {
  const tot = laborRows().reduce((s, r) => s + r.cost, 0);
  return `인건비 <b class="num">${wonT(tot)}</b> <span class="chip ok">예산에 그대로 반영</span>`;
}
function purChip() {
  const mat = planTotal();
  return mat ? `<span class="chip">재료/장비비 ${wonT(mat)}</span>` : '';
}

function form(lock) {
  const dis = lock ? 'disabled' : '';
  const meRow = people.find(p => p.id === S.user.id) || { id: S.user.id, name: S.user.name, rank: '', org: '' };
  const sel = people.filter(p => p.id !== S.user.id && f.people[p.id]?.on);              // 선택한 사람만 목록에(조직원이 많아도 짧게)
  const ppl = personRow(meRow, dis) + sel.map(p => personRow(p, dis)).join('');
  const marks = new Map(sel.map(p => [p.id, roleOf(f.people[p.id]) || '선택됨']));
  const pur = f.purchases.map((x, i) => `<div class="pur-row">
      <input class="fld" data-pur="${i}|item" maxlength="60" placeholder="품목(예: 개발 서버)" aria-label="구매 ${i + 1} 품목" value="${esc(x.item)}" ${dis}>
      <input class="fld" type="number" min="1" data-pur="${i}|qty" aria-label="구매 ${i + 1} 수량" placeholder="수량" value="${esc(x.qty)}" ${dis}>
      <input class="fld num" inputmode="numeric" data-pur="${i}|price" data-money="1" aria-label="구매 ${i + 1} 단가(원)" placeholder="단가(원)" value="${esc(moneyVal(x.price))}" ${dis}>
      <button class="btn btn-d" data-act="reg-pur-del" data-i="${i}" aria-label="구매 ${i + 1} 삭제" ${dis}>삭제</button></div>`).join('');
  return `<section class="pane"><div class="bold mb">1. 프로젝트 정보</div>
    <label class="lbl" for="rg-name">프로젝트명 <span class="muted">(앞에 구분을 고르세요 · 구분은 관리자가 설정 > 관리 > PJT 에서 정함)</span></label>
    <div class="row mb" style="gap:.4rem;flex-wrap:nowrap"><select id="rg-kind" class="sel" data-reg="kind" aria-label="프로젝트 구분" style="flex:0 0 auto" ${dis}><option value="">구분 선택</option>${[...kinds, ...(f.kind && !kinds.includes(f.kind) ? [f.kind] : [])].map(k => `<option value="${esc(k)}" ${f.kind === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
    <input id="rg-name" class="fld grow" style="min-width:0" data-reg="name" maxlength="60" value="${esc(f.name)}" ${dis}></div>
    <label class="lbl" for="rg-client">고객사 <span class="muted">(거래처에서 고르거나 직접 입력)</span></label><input id="rg-client" class="fld mb" list="rg-clients" data-reg="client" maxlength="60" value="${esc(f.client)}" ${dis}>
    <datalist id="rg-clients">${clients.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>
    <div class="lbl">근무 형태 <span class="muted">(프로젝트 구분과 별도 · 근무지는 고객사와 따로 적음)</span></div>
    <div class="row mb" role="radiogroup" aria-label="근무 형태">${['상주', '비상주', '미지정'].map(m => `<label class="stage-kind ${f.work.mode === m ? 'on' : ''}"><input type="radio" name="rg-work" data-regw="mode" value="${m}" ${f.work.mode === m ? 'checked' : ''} ${dis}> <b>${m}</b></label>`).join('')}</div>
    ${f.work.mode === '상주' ? `<label class="lbl" for="rg-site">근무지 <span class="muted">(필수)</span></label><input id="rg-site" class="fld mb" data-regws="1" maxlength="60" placeholder="예: 고객사 본사 3층" value="${esc(f.work.site)}" ${dis}>` : ''}
    ${f.work.mode === '비상주' ? `<label class="small mb" style="display:block"><input type="checkbox" id="rg-remote" data-regw="remote" ${f.work.remote ? 'checked' : ''} ${dis}> 원격 근무 가능</label>` : ''}
    <div class="grid2 mb"><div><label class="lbl" for="rg-mo">기간 (개월)</label><input id="rg-mo" type="number" min="1" max="60" class="fld" data-reg="months" value="${f.months}" ${dis}></div>
      <div><label class="lbl" for="rg-start">착수일 <span class="muted">(비우면 승인일)</span></label><input id="rg-start" type="date" class="fld" data-reg="start" value="${esc(f.start)}" ${dis}></div></div>
    ${stageForm(dis)}
    <div class="row mb"><div class="bold">2. 예산 배분</div><span class="small muted">인건비 + 매입 합계 + 외주비 + 기타비용, 제경비는 총액의 12%로 고정</span></div>
    <div class="grid2 mb"><div><label class="lbl" for="rg-out">외주비 (원)</label><input id="rg-out" inputmode="numeric" class="fld num" data-reg="outCost" data-money="1" value="${esc(moneyVal(f.outCost))}" ${dis}></div>
      <div><label class="lbl" for="rg-etc">기타비용 (원)</label><input id="rg-etc" inputmode="numeric" class="fld num" data-reg="etcCost" data-money="1" value="${esc(moneyVal(f.etcCost))}" ${dis}></div></div>
    ${splitTable()}
    <div class="row mb"><div class="bold">3. 투입 인력</div><span class="small muted">역할: PM·PL 은 선택, 그 외는 직접 기재 · PM 한 명 · 선택 ${chosen().length}명</span></div>
    <div>${ppl}</div>
    <div class="row mt">${toggleBtn('ppl', '+ 조직도에서 인력 선택', dis)}${sel.length ? `<span class="small muted">${sel.length}명 선택 · 다시 누르면 해제</span>` : ''}</div>
    ${dis ? '' : pickerHtml('ppl', { people, orgs, marks, exclude: new Set([S.user.id]) })}
    <div id="reg-labor" class="small mt">${laborChip()}</div>
    <div class="small muted mt">투입율 기본값: PM 50% · 역할에 '구매' 20% · 그 외 100%. 인건비는 설정의 직급별 기준 월 투입금 × 투입율 × 기간으로 산정합니다.</div>
    <div class="small muted mt">권한은 역할로 정해집니다: PM 승인 · PL 제안 · 역할에 '구매'가 들어가면 발주 제안 · 그 외는 할일 제안(PM이 방에서 조정).</div>
    <div class="row mb mt2"><div class="bold">4. 구매/매입품 계획</div><span class="small muted">주요 장비·품목 · 발주와 연결되어 완료 결산에 계획 대비 실제로 표시</span></div>
    ${pur || '<div class="small muted mb">등록한 품목이 없습니다.</div>'}
    <div class="row mt"><button class="btn" data-act="reg-pur-add" ${dis}>+ 품목 추가</button><span id="reg-pur-use">${purChip()}</span></div>
    <div class="small muted mt">결재선과 참조(통보)는 오른쪽 예산 결의서의 결재 칸 아래에서 바로 추가·순서 변경합니다.</div></section>`;
}

function preview() {
  if (sent) {
    const steps = ['작성', '상신', '결재', '프로젝트 개설'], cur = sent.status === '결재 중' ? 2 : sent.status === '승인' ? 4 : 1;
    const bar = `<div class="row mb">${steps.map((n, i) => `<span class="chip ${i < cur ? 'ok' : i === cur ? 'warn' : ''}">${i + 1}. ${n}</span>`).join('')}</div>`;
    let tail = '';
    if (sent.status === '승인' && sent.pid) tail = `<div class="pane mt"><div class="bold mb">프로젝트가 개설되었습니다</div><div class="small muted mb">예산이 결의 비율대로 배정되고 투입 인력이 프로젝트 방에 초대되었습니다. 구매 계획은 방의 '구매 계획'에서 바로 발주할 수 있습니다.</div>
      <button class="btn btn-p" data-act="page" data-id="pjt" data-pid="${esc(sent.pid)}">프로젝트 방으로 이동</button> <button class="btn" data-act="reg-new">새 결의서 작성</button></div>`;
    else if (sent.status !== '결재 중') tail = `<div class="row mt"><button class="btn btn-p" data-act="reg-edit">내용 고쳐서 다시 상신</button><button class="btn" data-act="reg-new">새 결의서 작성</button></div>`;
    else tail = '<div class="row mt"><button class="btn" data-act="reg-new">새 결의서 작성</button></div>';
    return bar + docHtml(sent) + tail;
  }
  const e = errors();
  const editor = `<div class="ln-edit"><div class="small bold mb">결재선 · 참조(통보)</div>${lineHtml(f.line || { approvers: [], notify: [] }, { people, orgs, drafterId: S.user.id, dis: '', prefix: 'ln' })}</div>`;
  return `<div class="row mb">${['작성', '상신', '결재', '프로젝트 개설'].map((n, i) => `<span class="chip ${i === 0 ? 'warn' : ''}">${i + 1}. ${n}</span>`).join('')}</div>${docHtml(draftDoc(), { preview: true, editor })}
    <div class="mt">${e.length ? `<div class="small mb" style="color:var(--bad)" role="alert">${e.map(esc).join('<br>')}</div>` : ''}
    <button class="btn btn-p" data-act="reg-submit" ${e.length ? 'disabled' : ''}>예산 결의 상신</button>
    <div class="small muted mt">결재선: ${previewLine(f.line, people, S.user.id, S.user.name).map(s => `${esc(s.name)}(${esc(s.role)})`).join(' → ')}${f.line.notify.length ? ` · 통보 ${previewNotify(f.line, people).map(n => esc(n.name)).join(', ')}` : ''}</div></div>`;
}

export function html() {
  const lock = !!sent;
  const lists = { todo: box.todo, mine: box.mine, done: box.done, notify: box.notify || [] };
  const cur = lists[tab] || [];
  const opened = open && [...box.todo, ...box.mine, ...box.done, ...(box.notify || [])].find(x => x.id === open);
  return `<div class="wrap"><div class="mb2"><div class="small muted">PJT등록 → 예산 결의</div><h1>프로젝트 등록과 예산 결의</h1>
      <p class="muted">프로젝트 정보·투입 인력·구매 계획·외주비·기타비용을 넣으면 총액과 예산 배분이 계산됩니다. 제경비는 총액의 12%입니다. 팀장 검토와 재무 결재가 끝나면 프로젝트 방이 자동으로 열립니다.</p></div>
    <div class="grid">${form(lock)}<section><div class="bold mb">5. 예산 결의서</div><div id="reg-prev">${preview()}</div></section></div>
    <section class="pane mt"><div class="row mb"><div class="bold">결재 문서함</div>
      <div class="tabs-l3" role="tablist" style="margin:0">${[['todo', `내 결재 차례 ${box.todo.length}`], ['mine', `내가 올린 문서 ${box.mine.length}`], ['done', `처리한 문서 ${box.done.length}`], ['notify', `통보 받은 문서 ${(box.notify || []).length}`]].map(([k, n]) => `<button class="tab ${tab === k ? 'on' : ''}" role="tab" aria-selected="${tab === k}" data-act="reg-tab" data-id="${k}">${n}</button>`).join('')}</div></div>
      ${inboxTable(cur, open)}${opened ? `<div class="mt">${docHtml(opened)}</div>` : ''}</section></div>`;
}

export async function act(a, el) {
  const r = await docAct(a, el, post, toast);
  if (r === 'noop') return false;
  if (r) return true;
  if (f.line && lineAct(a, el, f.line, 'ln')) return false;          // 결재선(결재·통보) 편집
  const pk = pickerAct(a, el);
  if (pk === true) return false;
  if (pk && pk.key === 'ppl') {                                       // 조직도에서 투입 인력 선택/해제
    const x = f.people[pk.uid] || { on: false, kind: 'etc', text: '' };
    f.people[pk.uid] = { ...x, on: !x.on };
    return false;
  }
  if (a === 'reg-tab') { tab = el.dataset.id; open = null; return false; }
  if (a === 'doc-open') { open = open === el.dataset.id ? null : el.dataset.id; return false; }
  if (a === 'reg-new') { f = blank(); closeAll(); f.line = { approvers: suggest.approvers.map(x => x.uid), notify: suggest.notify.map(x => x.uid) }; f.people[S.user.id] = { on: true, kind: 'PM', text: '' }; sent = null; return false; }
  if (a === 'reg-stage-preset') { f.stage = { ...f.stage, type: 'qual', names: [...TPL[el.dataset.id]] }; return false; }
  if (a === 'reg-pur-add') { f.purchases.push({ item: '', qty: 1, price: '', cat: 'mat' }); return false; }
  if (a === 'reg-pur-del') { f.purchases.splice(+el.dataset.i, 1); return false; }
  if (a === 'reg-edit') {
    const p = sent.payload;
    f = { kind: p.kind || '', name: p.name, client: p.client || '', months: p.months, start: p.start || '', outCost: p.out_cost || 0, etcCost: p.etc_cost || 0,
      stage: p.stage ? { ...blankStage(), ...p.stage, names: p.stage.names ? [...p.stage.names] : [...TPL.SI], target: p.stage.target ?? '' } : { ...blankStage(), names: [...(TPL[p.tpl] || TPL.SI)] },
      people: Object.fromEntries(p.people.map(x => [x.uid, { on: true, kind: ['PM', 'PL'].includes(x.role) ? x.role : 'etc', text: ['PM', 'PL'].includes(x.role) ? '' : x.role, rate: x.rate != null ? Math.round(x.rate * 100) : undefined }])),
      purchases: (p.purchases || []).map(x => ({ item: x.item, qty: x.qty, price: x.price, cat: 'mat' })),
      work: { mode: p.work?.mode || '미지정', site: p.work?.site || '', remote: !!p.work?.remote } };
    f.line = sent.notify ? { approvers: sent.line.slice(1).map(x => x.uid), notify: sent.notify.map(x => x.uid) } : f.line || { approvers: [], notify: [] };
    sent = null;
    return false;
  }
  if (a === 'reg-submit') {
    if (errors().length) return false;
    sent = await post('/approvals/reg', {
      kind: f.kind, name: f.name.trim(), client: f.client.trim(), months: +f.months, start: f.start || null,
      work_mode: f.work.mode, work_site: f.work.mode === '상주' ? f.work.site.trim() : '', remote_ok: f.work.mode === '비상주' ? !!f.work.remote : null,
      stage: f.stage.type === 'qual' ? { type: 'qual', names: f.stage.names.map(n => n.trim()) } : { type: 'quant', metric: f.stage.metric.trim(), target: +f.stage.target, unit: f.stage.unit.trim() },
      auto: true, out_cost: won0(f.outCost), etc_cost: won0(f.etcCost), people: chosen(),
      purchases: f.purchases.map(x => ({ item: x.item.trim(), qty: Math.trunc(+x.qty), price: Math.trunc(+x.price), cat: 'mat' })),
      line: { approvers: [...f.line.approvers], notify: [...f.line.notify] },
    });
    toast(sent.status === '승인' ? '결재 없이 바로 승인되었습니다.' : `상신했습니다 (${sent.no}).`);
    return true;
  }
  return false;
}

export function input(el) {
  if (pickerInput(el)) return 'rerender';
  if (el.dataset.reg) {
    const k = el.dataset.reg;
    f[k] = el.dataset.money ? moneyInput(el) : k === 'months' ? (el.value === '' ? '' : Math.trunc(+el.value)) : el.value;
    refresh();
  } else if (el.dataset.regws) {
    f.work.site = el.value;
    refresh();
  } else if (el.dataset.regt) {
    f.people[el.dataset.regt].text = el.value;
    refresh();
  } else if (el.dataset.stname !== undefined) {
    f.stage.names[+el.dataset.stname] = el.value;
    refresh();
  } else if (el.dataset.sq) {
    f.stage[el.dataset.sq] = el.value;
    refresh();
  } else if (el.dataset.regrate) {
    f.people[el.dataset.regrate].rate = el.value;
    refresh();
  } else if (el.dataset.pur) {
    const [i, k] = el.dataset.pur.split('|');
    f.purchases[+i][k] = k === 'item' || k === 'cat' ? el.value : el.dataset.money ? moneyInput(el) : (el.value === '' ? '' : Math.trunc(+el.value));
    refresh();
  }
}
function refresh() {      // 입력 중 포커스를 잃지 않도록 미리보기·산정표만 다시 그린다
  const p = document.getElementById('reg-prev');
  if (p) p.innerHTML = preview();
  const sp = document.getElementById('reg-split');
  if (sp) sp.innerHTML = splitInner();
  const lb = document.getElementById('reg-labor');
  if (lb) lb.innerHTML = laborChip();
  const u = document.getElementById('reg-pur-use');
  if (u) u.innerHTML = purChip();
}

export function change(el) {
  if (el.dataset.regp) { const x = f.people[el.dataset.regp] || { kind: 'etc', text: '' }; f.people[el.dataset.regp] = { ...x, on: el.checked }; return 'rerender'; }
  if (el.dataset.regw === 'mode') { f.work = { ...f.work, mode: el.value }; return 'rerender'; }      // v5.7d 근무 형태
  if (el.dataset.regw === 'remote') { f.work.remote = el.checked; refresh(); return; }
  if (el.dataset.regk) { f.people[el.dataset.regk] = { ...f.people[el.dataset.regk], kind: el.value }; return 'rerender'; }
  if (el.dataset.stype) { f.stage.type = el.dataset.stype; return 'rerender'; }
  if (el.dataset.stn) {          // 단계 수 변경: 앞 단계 명칭은 유지하고 늘어난 칸은 비워 둔다
    const n = +el.value, cur = f.stage.names;
    f.stage.names = Array.from({ length: n }, (_, i) => cur[i] ?? '');
    return 'rerender';
  }
  if (el.dataset.reg === 'start') { f.start = el.value; refresh(); }
  if (el.dataset.reg === 'kind') { f.kind = el.value; refresh(); }
}
