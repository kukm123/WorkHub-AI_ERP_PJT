/**
 * 카드 렌더러: geo(위치 확인 후 기록), punch(기록 결과), summary(퇴근 요약), leave, ot, planned(예정 안내), help.
 * 카드는 메시지에 저장되는 순수 데이터(JSON)로 표현한다.
 * 구현 시점: Phase 2
 */
import { addDays, hh, hm, md, mdy } from '../core/dates.js';
import { posOptions } from '../core/positions.js';
import { chip, esc, meters } from '../core/util.js';
import { CMDS } from './cmddefs.js';
import { fileCard, selCard } from './mydocs.js';
import { monthHtml, monthOpen } from './weekboard.js';
import { cardHtml as dashCard } from './dash.js';
import { cardHtml as entryCard } from './entry.js';
import { cardHtml as actionCard } from './actions.js';
import { cardHtml as stockCard } from './stock.js';

export const KIND = { in: '출근', out: '퇴근', field: '외근', dirIn: '직출근', dirOut: '직퇴근' };

export function html(m) {
  const c = m.card;
  switch (c.type) {
    case 'geo':      // 예전 방식으로 저장된 카드(지금은 질문 카드로 바뀜)
      return `<div class="card"><div class="card-k">GPS 근태 · ${KIND[c.kind] || ''}</div><div class="small muted">이전 방식의 카드입니다. 다시 /${KIND[c.kind] || '출근'} 으로 기록하세요.</div></div>`;
    case 'ask': {
      const done = c.state;
      // 예 → 같은 말풍선 안에서 기록 결과 문장과 찍힌 위치 지도로 바뀐다(c.done · c.spot, punch.record 가 채움)
      const spot = c.spot && Number.isFinite(+c.spot.lat) && Number.isFinite(+c.spot.lng) ? c.spot : null;
      const result = c.done ? `<div class="bold mt" style="line-height:1.5">${esc(c.done)}</div>` : '';
      const map = spot ? `<div class="sum-map punch-map" id="pmc-${esc(m.id)}" data-lat="${+spot.lat}" data-lng="${+spot.lng}" role="img" aria-label="${esc(`기록된 위치${spot.place ? ': ' + spot.place : ''} 지도`)}"></div>`
        + (spot.place ? `<div class="small muted punch-map-cap">📍 ${esc(spot.place)}</div>` : '') : '';
      return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">${c.timeOnly ? '시간 기록' : 'GPS 근태'} · ${esc(KIND[c.kind] || '')}</div><div class="bold" style="line-height:1.5">${esc(c.text)}</div>
        ${c.sim && !c.done ? `<div class="row mt"><span class="small muted">시연 위치</span><select class="sel" data-pos-msg="${m.id}" aria-label="시연 위치" ${done ? 'disabled' : ''}>${posOptions(c.sim)}</select></div>` : ''}
        <div class="row mt">${done ? chip(done === 'yes' ? '예' : done === 'no' ? '아니오' : '기록 안 됨', done === 'yes' ? 'ok' : done === 'no' ? '' : 'bad')
          : m.demo ? `<button class="btn btn-p" disabled>예</button><button class="btn" disabled>아니오</button>`
          : `<button class="btn btn-p" data-act="chat-ask" data-do="yes" data-mid="${m.id}">예</button><button class="btn" data-act="chat-ask" data-do="no" data-mid="${m.id}">아니오</button>`}</div>${result}${map}</div>`;
    }
    case 'consent': {           // 위치정보 수집·이용 동의(운영, 첫 GPS 기록 전)
      const done = c.state;
      return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">위치정보 수집·이용 동의</div><div class="small" style="line-height:1.6">${esc(c.text)}</div>
        <div class="row mt">${done ? chip(done === 'yes' ? '동의함' : done === 'cancel' ? '취소함' : '동의 안 함', done === 'yes' ? 'ok' : '')
          : `<button class="btn btn-p" data-act="chat-consent" data-do="yes" data-mid="${m.id}">동의</button><button class="btn" data-act="chat-consent" data-do="no" data-mid="${m.id}">동의 안 함(시간만 기록)</button>`}</div></div>`;
    }
    case 'punch': {
      const r = c.r, wait = r.status === '확인대기';
      return `<div class="card"><div class="card-k">근태 · ${esc(r.kind_name)}</div><div class="bold tabular" style="font-size:1.1rem">${hm(r.t)} ${esc(r.kind_name)} 완료</div>
        <div class="muted small">${r.time_only || r.dist == null ? 'GPS 없음 · 시간만 기록' : r.client ? '외근지 · ' + esc(r.client) + ' (등록 거래처)' : esc(r.site) + ' · 사업장과 ' + meters(r.dist)}</div>
        <div class="mt">${chip(r.status, wait ? 'warn' : 'ok')}${wait ? '<div class="small muted mt">관리자 확인 대기입니다. 확인이 없으면 다음 기록 후 자동 승인되어 기록된 시간으로 산정됩니다.</div>' : ''}</div></div>`;
    }
    case 'summary': {
      const span = (a, b) => `${hm(a)}~${b ? (b.slice(0, 10) === a.slice(0, 10) ? hm(b) : md(b.slice(0, 10)) + ' ' + hm(b)) : '근무 중'}`;
      const many = (c.pairs || []).length > 1;
      const mapBtn = (which, time) => (!time || m.demo ? '' : `<button type="button" class="btn tiny" data-act="sum-map" data-mid="${m.id}" data-which="${which}" aria-expanded="${c.map === which ? 'true' : 'false'}">지도</button>`);
      const mapRow = () => {
        if (!c.map || m.demo) return '';
        const g = c.gps?.[c.map];
        if (c.mapErr) return `<div class="sum-map-row small muted">${esc(c.mapErr)}</div>`;
        if (!g) return `<div class="sum-map-row small muted">${c.map === 'in' ? '출근' : '퇴근'} 기록에 GPS가 없습니다.</div>`;
        const label = `${c.map === 'in' ? '출근' : '퇴근'} 위치${g.place ? ' · ' + g.place : ''}`;
        return `<div class="sum-map-row"><div class="sum-map" id="sum-map-${m.id}-${c.map}" data-lat="${g.lat}" data-lng="${g.lng}" role="img" aria-label="${esc(label)}"></div>
          <div class="small muted mt">${esc(label)} · ${Number(g.lat).toFixed(5)}, ${Number(g.lng).toFixed(5)}</div></div>`;
      };
      return `<div class="card" style="width:min(30rem,100%)"><div class="card-k">오늘 근태 요약</div>
        ${c.carry ? `<div class="sum-carry small mb"><b>${md(c.carry.in.slice(0, 10))} ${hm(c.carry.in)} 출근 → ${md(c.carry.out.slice(0, 10))} ${hm(c.carry.out)} 퇴근</b><br>
          <span class="muted">퇴근은 출근한 날 근무로 계산합니다(철야)${c.carry.net != null ? ` · ${md(c.carry.in.slice(0, 10))} 근무 ${hh(c.carry.net)}` : ''}.</span>
          ${c.fixAsked ? '' : `<div class="row mt"><span class="small grow">퇴근을 못 찍은 거였나요?</span><button class="btn tiny" data-act="chat-fixstart" data-mid="${m.id}">퇴근 시각 정정</button></div>`}</div>` : ''}
        <div class="sum-times"><div><div class="small muted">출근</div><div class="row" style="align-items:center;gap:.35rem"><div class="bold tabular">${c.in ? hm(c.in) : '-'}</div>${mapBtn('in', c.in)}</div></div><div><div class="small muted">퇴근</div><div class="row" style="align-items:center;gap:.35rem"><div class="bold tabular">${c.out ? hm(c.out) : '-'}</div>${mapBtn('out', c.out)}</div></div>${mapRow()}<div><div class="small muted">오늘 근무</div><div class="bold tabular">${c.worked == null ? '…' : hh(c.worked)}</div></div></div>
        ${many ? `<div class="small mb">오늘 기록 ${c.pairs.map(([a, b]) => `<span class="chip tabular">${span(a, b)}</span>`).join(' ')}</div>` : ''}
        <div class="small">${c.week_worked == null ? '이번 주 실근무 집계 중…' : `이번 주 실근무 <b>${hh(c.week_worked)}</b> / 소정 <b>${hh(c.week_sched)}</b>${c.week_ot ? ` · 초과 ${hh(c.week_ot)}` : ''}`}</div>
        <div class="small muted mt">일일 업무보고는 '일일 업무보고 만들어 줘'라고 말하면 오늘 업무 기록·일정으로 초안을 만들어 드려요(저장은 확인 카드 뒤에).</div></div>`;
    }
    case 'missout': {        // 지난 날 출근이 열린 채로 출근하려 할 때(v4.51)
      const done = c.state, at = `${md(c.in.t.slice(0, 10))} ${hm(c.in.t)}`;
      return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">퇴근 기록 없음</div>
        <div class="bold" style="line-height:1.5">${at} ${esc(c.in.kind_name)} 후 퇴근 기록이 없습니다. 철야 근무였나요, 퇴근을 못 찍었나요?</div>
        <div class="small muted mt">철야: 지금 퇴근으로 기록하고(출근~지금이 ${md(c.in.t.slice(0, 10))} 근무) 이어서 출근합니다. · 퇴근 누락: 실제 퇴근 시각을 입력하면 관리자 확인 후 반영되고, 이어서 출근합니다.</div>
        <div class="row mt">${done ? (done === 'cancel' ? chip('취소함') : chip(done === 'night' ? '철야 → 지금 퇴근' : '퇴근 누락 → 시각 입력', 'ok'))
          : `<button class="btn" data-act="chat-miss" data-do="night" data-mid="${m.id}">철야였어요 (지금 퇴근)</button><button class="btn btn-p" data-act="chat-miss" data-do="miss" data-mid="${m.id}">퇴근을 못 찍었어요</button>`}</div></div>`;
    }
    case 'fixout': {         // 퇴근 시각 입력 → 관리자 확인(v4.51)
      const d0 = c.in.t.slice(0, 10), d1 = addDays(d0, 1), lock = c.state ? 'disabled' : '';
      const lim = c.next ? `${md(c.next.t.slice(0, 10))} ${hm(c.next.t)} 기존 ${esc(c.next.kind_name)} 앞` : '지금보다 앞';
      return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">퇴근 정정 · 관리자 확인</div>
        <div class="bold">${md(d0)} ${hm(c.in.t)} ${esc(c.in.kind_name)}의 실제 퇴근 시각</div>
        <div class="row mt" style="gap:.4rem"><select class="sel" data-fx="${m.id}" data-f="date" aria-label="퇴근 날짜" ${lock}>${[d0, d1].map(d => `<option value="${d}" ${d === c.date ? 'selected' : ''}>${md(d)}${d === d1 ? ' (다음 날)' : ''}</option>`).join('')}</select>
          <input type="time" class="fld" style="width:8rem" data-fx="${m.id}" data-f="time" value="${esc(c.time || '')}" aria-label="퇴근 시각" ${lock}></div>
        <div class="small muted mt">출근 뒤 · ${lim}이어야 합니다. 기존 기록은 지우지 않고 정정 기록을 더하며, 관리자가 확인하기 전에는 이 출근의 근무시간을 계산하지 않습니다.</div>
        <div class="row mt">${c.state === 'sent' ? `${chip('정정 요청함', 'ok')} ${chip('관리자 확인 대기', 'warn')}` : c.state === 'cancel' ? chip('취소함')
          : `<button class="btn btn-p" data-act="chat-fix" data-do="send" data-mid="${m.id}">정정 요청</button><button class="btn" data-act="chat-fix" data-do="cancel" data-mid="${m.id}">취소</button>`}</div></div>`;
    }
    case 'leave': {
      if (!c.items) {           // v4.97 이전 카드(저장된 대화)
        return `<div class="card"><div class="card-k">휴가 신청</div><div class="bold">${esc(c.kind)} · ${md(c.date)} · ${c.half === 'am' ? '오전반차' : c.half === 'pm' ? '오후반차' : '종일'}</div>
        <div class="mt">${chip('승인 대기', 'warn')}</div><div class="small muted mt">연차 잔여 ${(c.annual_left ?? 0).toFixed(2)}일 · 보상휴가 잔여 ${(c.comp_balance ?? 0).toFixed(1)}시간</div></div>`;
      }
      // v4.98 날짜별 내역 · 지금 잔여 → 승인 뒤 잔여 · [신청 취소]
      const b = c.balance, u = b.unit, f = x => (Math.round(x * 100) / 100).toString();
      const days = c.items.length > 1 ? `<div class="small mt" style="line-height:1.6">${c.items.map(i => `<div class="tabular">${md(i.date)} ${esc(i.label)}</div>`).join('')}</div>` : '';
      const st = c.state === 'cancel' ? chip('취소함') + (c.cancelNote ? ` <span class="small muted">${esc(c.cancelNote)}</span>` : '')
        : `${chip('승인 대기', 'warn')} <button class="btn tiny" data-act="chat-lvcancel" data-mid="${m.id}" data-confirm="${esc(c.summary)} 신청을 취소할까요?">신청 취소</button>`;
      return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">휴가 신청</div><div class="bold">${esc(c.summary)}</div>${days}
        <div class="small mt lv-bal" style="line-height:1.6">${esc(b.type)} 잔여 <b>${f(b.now)}${u}</b>${b.pending ? ` · 대기 중 다른 신청 ${f(b.pending)}${u}` : ''} · 이번 신청 <b>${f(b.this)}${u}</b><br>
          → 모두 승인되면 잔여 <b class="${b.after < 0 ? 'bad-t' : ''}">${f(b.after)}${u}</b>${b.after < 0 && b.type === '연차' ? ' (선사용 · 다음 부여에서 상계)' : ''}</div>
        ${c.warn ? `<div class="small mt bad-t">⚠ ${esc(c.warn)}</div>` : ''}<div class="row mt" style="align-items:center">${st}</div>
        <div class="small muted mt">관리자가 승인하면 잔여에서 차감되고, 승인·반려되면 여기 my AI 로 알려 드립니다. 승인 뒤에도 오늘 이후 날짜는 취소할 수 있습니다.</div></div>`;
    }
    case 'ot':
      return `<div class="card"><div class="card-k">연장근무 신청</div><div class="bold">${mdy(c.date, c.day)} ${esc(c.from)}~${esc(c.to)}</div>
        ${c.reason ? `<div class="small muted mt">사유: ${esc(c.reason)}</div>` : ''}${c.warn ? `<div class="small mt bad-t">⚠ ${esc(c.warn)}</div>` : ''}
        <div class="row mt" style="align-items:center">${c.state === 'cancel' ? chip('취소함') : chip('승인 대기', 'warn') + (c.id ? ` <button class="btn tiny" data-act="chat-otcancel" data-mid="${m.id}" data-confirm="${mdy(c.date, c.day)} ${esc(c.from)}~${esc(c.to)} 연장 신청을 취소할까요?">신청 취소</button>` : '')}</div>
        <div class="small muted mt">관리자가 승인하면 외근일의 초과로 인정됩니다. 일반 근무일은 실제 근무 기록으로 산정됩니다. 승인·반려되면 여기 my AI 로 알려 드립니다.</div></div>`;
    case 'auto': return autoCard(m);
    case 'autodone': {
      const r = c.r, client = r.kind === 'dirIn' || r.kind === 'dirOut';
      return `<div class="card" style="width:min(32rem,100%)"><div class="card-k">자동 ${c.kind === 'in' ? '출근' : '퇴근'} ${chip('자동')}</div>
        <div class="bold tabular" style="font-size:1.1rem">${hm(r.t)} ${esc(r.kind_name)} 기록</div>
        <div class="muted small">${esc(r.place || r.site || '')}${client ? ' · 등록 거래처라 ' + esc(r.kind_name) + '으로 기록(관리자 확인 대기, 확인이 없으면 자동 승인)' : ' · 사업장 반경 안'}</div>
        <div class="small muted mt">잘못 기록됐으면 [취소]를 누르세요. 취소하기 전까지 이 기록이 유지됩니다.</div>
        <div class="row mt">${c.state === 'cancel' ? chip('취소함') : m.demo ? '' : `<button class="btn" data-act="auto-cancel" data-id="${esc(r.id)}" data-mid="${m.id}" data-confirm="${hm(r.t)} 자동 ${esc(r.kind_name)} 기록을 취소할까요?">취소</button>`}</div></div>`;
    }
    case 'autofail': {
      const k = c.kind === 'in' ? 'in' : 'out', name = k === 'in' ? '출근' : '퇴근';
      const btns = c.code === 'auto_outside' || c.code === 'auto_window' || c.code === 'auto_notify_only'
        ? `<div class="row mt"><button class="btn btn-p" data-act="chat-chip" data-cmd="/${name}" data-send="1">${name}</button><button class="btn" data-act="chat-chip" data-cmd="/직${name}" data-send="1">직${name}</button></div>` : '';
      return `<div class="card" style="width:min(32rem,100%)"><div class="card-k">자동 ${name} · 기록 안 됨</div><div class="small" style="line-height:1.6">${esc(c.text)}</div>${btns}</div>`;
    }
    case 'proposal': {
      const line = esc(c.command + (c.args ? ' ' + c.args : ''));
      const d = c.detail;
      const diff = d?.leave ? `<div class="small mt" style="line-height:1.6">${(d.before || []).map(x => `<div class="muted">${esc(x)}</div>`).join('')}${(d.after || []).map(x => `<div><b>${esc(x)}</b></div>`).join('')}</div>`
        : d ? `<div class="small mt" style="line-height:1.6">${d.scope === 'company' ? chip('회사 기본값', 'warn') + ' ' : ''}${d.changed ? '' : '<span class="muted">바뀌는 내용이 없습니다.</span>'}
        ${(d.after || []).map((a, i) => (d.before?.[i] && d.before[i] !== a ? `<div><span class="muted" style="text-decoration:line-through">${esc(d.before[i])}</span><br>→ <b>${esc(a)}</b></div>` : `<div class="muted">${esc(a)}</div>`)).join('')}</div>` : '';
      return `<div class="card"><div class="card-k">my AI 제안 · ${d?.blocked ? '신청할 수 없습니다' : '아직 실행되지 않았습니다'}</div><div class="bold">${esc(c.summary)}</div>${diff}<div class="small muted tabular mt">${line}</div>
        <div class="row mt">${c.state === 'run' ? chip('실행함', 'ok') : c.state === 'cancel' ? chip('취소함') : d?.blocked ? chip('신청 불가', 'bad') : m.demo ? `<button class="btn btn-p" disabled>실행</button><button class="btn" disabled>취소</button>` : `<button class="btn btn-p" data-act="chat-prop" data-do="run" data-mid="${m.id}">실행</button><button class="btn" data-act="chat-prop" data-do="cancel" data-mid="${m.id}">취소</button>`}</div></div>`;
    }
    case 'explist': {
      const items = c.items || [];
      const won = n => Number(n || 0).toLocaleString('ko-KR') + '원';
      const total = items.reduce((s, it) => s + it.amt, 0);
      const picked = items.filter(it => it.on);
      const pickedSum = picked.reduce((s, it) => s + it.amt, 0);
      const lock = (!!c.confirmed && !c.live) || c.state === 'cancel';
      const done = c.confirmed
        ? `<div class="small mt">${c.live ? `체크된 ${picked.length}건을 이달 경비 내역으로 확정했습니다. 체크를 바꾸면 내역이 수정됩니다.` : `체크된 ${picked.length}건으로 확정 양식을 만들었습니다. 양식에서 확인, 수정, 취소를 고릅니다.`}</div>`
        : c.state === 'cancel' ? `<div class="row mt">${chip('취소함')}<span class="small muted">확정하지 않았습니다.</span></div>`
        : `<div class="row mt"><button type="button" class="btn btn-p" data-act="exp-ok" data-mid="${m.id}">경비 내역으로 확정</button></div>`;
      const checks = items.map((it, i) => `<div class="row" style="justify-content:space-between;gap:.75rem"><span class="tabular">${i + 1}. ${it.date ? esc(md(it.date)) + ' ' : ''}${esc(it.label)} ${won(it.amt)}</span><span class="row" style="gap:.35rem;flex-wrap:nowrap">${c.live && it.id && !c.state ? `<button type="button" class="btn tiny" data-act="exp-del" data-mid="${m.id}" data-id="${esc(it.id)}" data-confirm="${it.date ? esc(md(it.date)) + ' ' : ''}${esc(it.label)} ${won(it.amt)}을 경비에서 뺄까요?" aria-label="${i + 1}번 빼기">빼기</button>` : ''}<button type="button" class="btn" data-act="exp-check" data-mid="${m.id}" data-i="${i}" aria-pressed="${it.on ? 'true' : 'false'}" aria-label="${i + 1}번 ${it.on ? '체크 해제' : '체크'}" ${lock ? 'disabled' : ''}>${it.on ? 'V' : '□'}</button></span></div>`).join('')
        || '<div class="muted">이 달 모아 둔 내역이 없습니다.</div>';
      return `<div class="card" style="width:min(32rem,100%)"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:.75rem"><div class="bold">${esc(c.lead || '모아 둔 내역입니다. 결산으로 넘길 건만 체크해 주세요.')}</div><span class="small muted">체크</span></div>
        <div class="col small mt">${checks}</div>
        <div class="small tabular mt">총 ${items.length}건의 금액 ${won(total)} 입니다.</div>
        <div class="small tabular">체크된 ${picked.length}건의 금액은 ${won(pickedSum)} 입니다.</div>${done}</div>`;
    }
    case 'expdup':
      return `<div class="card"><div class="bold">${esc(c.text)}</div><div class="small muted mt">같은 날 같은 금액이 한 건 더 있으면 [한 건 더 담기]를 누르세요.</div>
        <div class="row mt">${c.state === 'add' ? chip('한 건 더 담음', 'ok') : c.state === 'no' ? chip('그대로 둠') : `<button type="button" class="btn btn-p" data-act="exp-again" data-do="add" data-mid="${m.id}">한 건 더 담기</button><button type="button" class="btn" data-act="exp-again" data-do="no" data-mid="${m.id}">그대로 두기</button>`}</div></div>`;
    case 'slip': {
      const rows = (c.rows || []).map(([k, v]) => {
        const num = /원$/.test(String(v)) ? ' class="num"' : '';
        return `<tr><th>${esc(k)}</th><td${num}>${esc(String(v))}</td></tr>`;
      }).join('');
      const stamp = c.state === 'ok' ? (c.how === 'auto' ? '5초가 지나 확인으로 등록했습니다.' : '확인되어 등록했습니다.')
        : c.state === 'edit' ? '수정을 선택했습니다. 바꿀 내용을 이어서 말해 주세요.'
        : c.state === 'cancel' ? '취소했습니다. 등록하지 않았습니다.' : '';
      const foot = c.state
        ? `<div class="exp-doc-foot">${esc(stamp)}</div>`
        : `<div class="exp-doc-foot">5초 안에 확인·수정·취소를 고르지 않으면 확인으로 등록됩니다.</div>`;
      const actions = c.state ? '' : `<div class="row mt"><button type="button" class="btn btn-p" data-act="slip-act" data-do="ok" data-mid="${m.id}">확인</button><button type="button" class="btn" data-act="slip-act" data-do="edit" data-mid="${m.id}">수정</button><button type="button" class="btn" data-act="slip-act" data-do="cancel" data-mid="${m.id}">취소</button><span class="small muted tabular">${c.left}초 후 자동 확인</span></div>`;
      return `<div class="card" style="width:min(32rem,100%)"><div class="exp-doc"><div class="exp-doc-k">${esc(c.kicker || 'CONFIRMATION')}</div><h3>${esc(c.title || '확정 양식')}</h3>${c.meta ? `<div class="exp-doc-meta">${esc(c.meta)}</div>` : ''}
        <table class="exp-doc-tbl"><tbody>${rows}</tbody></table>${foot}</div>${actions}</div>`;
    }
    case 'how':
      return `<div class="card" style="width:min(32rem,100%)"><div class="card-k">${esc(c.title)}</div><div class="bold">${esc(c.lead)}</div>
        <div class="col small mt">${(c.steps || []).map(s => `<div>${esc(s)}</div>`).join('')}</div>
        ${c.sample ? `<div class="small muted tabular mt" style="white-space:pre-wrap">${esc(c.sample)}</div>` : ''}</div>`;
    case 'stock': return stockCard(m);
    case 'pjtgo': {
      const links = (c.links || []).map(l => {
        const cls = `btn${l.primary ? ' btn-p' : ''}`;
        if (m.demo) return `<button type="button" class="${cls}" disabled title="시연입니다. 실제 대화에서는 이 버튼이 화면을 엽니다.">${esc(l.label)}</button>`;
        return `<button type="button" class="${cls}" data-act="page" data-id="${esc(l.page)}" ${l.pid ? `data-pid="${esc(l.pid)}"` : ''}>${esc(l.label)}</button>`;
      }).join('');
      return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">PJT</div><div class="bold">${esc(c.title || '')}</div>
        <div class="small mt">${esc(c.lead || '')}</div><div class="row mt" style="flex-wrap:wrap">${links}</div></div>`;
    }
    case 'planned':
      return `<div class="card"><div class="card-k">${chip('예정', 'warn')} ${esc(c.name)}</div><div class="small">이 기능은 서버 연동 전입니다. 입력하신 내용은 저장되지 않았습니다.</div>
        <div class="small muted mt">${esc(c.name)}은(는) 해당 서버 API가 만들어지면 이 대화창에서 바로 사용할 수 있습니다.</div></div>`;
    case 'help':
      return `<div class="card" style="width:min(32rem,100%)"><div class="card-k">명령어</div><div class="col small">${CMDS.map(c2 => `<div class="row" style="flex-wrap:nowrap;align-items:flex-start"><b style="min-width:4rem">${c2[0]}</b><span class="muted">${esc(c2[1])}${c2[2] ? '' : ' ' + chip('예정', 'warn')}</span></div>`).join('')}</div>
        <div class="muted small mt">입력창에 / 를 치면 명령어가 나오고 Tab 으로 자동완성됩니다. 조회 명령(/근무 /PJT /재고 /경비 /대시보드, 인자 없는 /자동출퇴근)은 바로 보여 주고, 출퇴근은 위치를 확인한 뒤 기록합니다. 휴가·연장·자동 출퇴근 변경처럼 저장되는 명령은 제안 카드로 보여 주며 [실행]을 누르거나 '네'라고 답해야 처리됩니다. 말로 요청해도 AI가 이해해 조회하거나 같은 제안 카드를 띄웁니다. 근태·휴가와 무관한 질문은 웹을 검색해 답합니다(한 사람당 하루 입력 200만·출력 100만 토큰, 둘 중 하나라도 모두 쓰면 일반 챗봇으로 전환).</div></div>`;
    case 'dash': return dashCard(m);                      // 본인 맞춤 대시보드 [열기]
    case 'brief': return briefCard(c.data || {}, m.id);    // v4.83 오늘 안내(그날 첫 화면)
    case 'action': return actionCard(m);                       // v5.3 확인 카드([실행]/[저장]·[취소])
    case 'entry': return entryCard(m);                         // v4.96 일정·투두 등록 양식([입력][수정][취소])
    case 'work': return workCard(c.data || {}, m.id, c.map);   // v4.91 근무 기록(오늘·이번 주·이번 달) 시계열 카드
    case 'myfile': return fileCard(m);          // 내 문서(OCR → md → 300자 요약)
    case 'selsum': return selCard(c);           // 범위 지정 요약
    case 'examples':
      return `<div class="card" style="width:min(32rem,100%)"><div class="card-k">사용 방법 예시</div><div class="col small">
        <div><b>출퇴근</b> <span class="muted">/출근 · /퇴근 · /직출근 · /직퇴근</span></div>
        <div class="mt"><b>자동 출퇴근</b> <span class="muted">/자동출퇴근 · 말로: 자동 출퇴근 켜줘 · 나는 8시 30분부터 10분마다 확인해줘 · 거래처에서는 자동 출근하지 마</span></div>
        <div class="mt"><b>휴가</b> <span class="muted">/연차 12/24 · /오전반차 12/28 · /오후반차 내일 · 여러 날 /연차 12/23 오후 ~ 12/26 오전</span></div>
        <div class="muted">보상휴가는 뒤에 보상(예: /연차 12/24 보상), 30분 단위는 /보상휴가 12/24 1.5시간 늦게출근. 신청 카드의 [신청 취소]로 취소</div>
        <div class="mt"><b>연장</b> <span class="muted">/연장 2 · /연장 12/2 4시간 · /연장 18:00~21:00</span></div>
        <div class="mt"><b>경비</b> <span class="muted">결재 문자를 붙여 넣거나 12/16 택시 12800. 체크한 건만 이달 경비로 확정. 영수증은 선택</span></div>
      </div>
        <div class="muted small mt">출퇴근 버튼은 바로 기록합니다. 휴가·연장은 입력창에 예시가 채워지면 날짜와 시간을 바꾼 뒤 전송하세요. 말로 요청해도 됩니다. 전체 명령은 /도움말</div></div>`;
  }
  return '';
}

const PUSH_TXT = { on: '이 기기에서 알림 받는 중', off: '이 기기 알림 꺼짐', denied: '이 기기에서 알림이 차단됨(휴대폰·브라우저 설정에서 허용)', unsupported: '이 브라우저는 알림 미지원(휴대폰에 설치한 앱에서 켜기)' };

/** /자동출퇴근 설정 카드: 현재 설정 · 오늘 확인 구간 · 알림 · 말로 바꾸는 예시(누르면 입력창에 채움) */
function autoCard(m) {
  const c = m.card, t = c.today || {};
  const changed = c.after ? `<div class="small mt" style="line-height:1.6">${chip(c.scope === 'company' ? '회사 기본값 저장함' : '저장함', 'ok')}
      ${c.after.map((a, i) => (c.before?.[i] && c.before[i] !== a ? `<div><span class="muted" style="text-decoration:line-through">${esc(c.before[i])}</span> → <b>${esc(a)}</b></div>` : '')).join('')}</div>` : '';
  const today = t.ok
    ? `오늘 출근 확인 ${esc(t.in.from)}~${esc(t.in.to)} · 퇴근 확인 ${esc(t.out.from)}~${esc(t.out.to)}${(t.skip || []).length ? ' · 반차로 ' + t.skip.map(k => (k === 'in' ? '출근' : '퇴근')).join('·') + ' 제외' : ''}`
    : esc(t.why || '');
  const ex = (c.examples || []).filter(e => c.is_admin || !e.say.startsWith('(관리자)'))
    .map(e => `<button class="btn tiny" style="text-align:left" data-act="chat-chip" data-cmd="${esc(e.say)}" title="${esc('/자동출퇴근 ' + e.cmd)}">${esc(e.say)}</button>`).join('');
  const pushBtn = m.demo || c.push === 'unsupported' || c.push === 'denied' ? ''
    : `<button class="btn${c.push === 'on' ? '' : ' btn-p'}" data-act="auto-push" data-do="${c.push === 'on' ? 'off' : 'on'}" data-mid="${m.id}">${c.push === 'on' ? '이 기기 알림 끄기' : '이 기기 알림 켜기'}</button>`;
  return `<div class="card" style="width:min(34rem,100%)"><div class="card-k">자동 출퇴근 · ${c.after ? '바꾼 설정' : '지금 설정'}</div>${c.after ? '' : '<div class="small muted">지금 적용 중인 자동 출퇴근 설정입니다.</div>'}
    <div class="col small" style="line-height:1.6">${(c.lines || []).map((l, i) => `<div${i ? '' : ' class="bold"'}>${esc(l)}</div>`).join('')}</div>${changed}
    <div class="small muted mt">${today}</div>
    <div class="small mt">${esc(PUSH_TXT[c.push] || '')}${c.devices ? ` · 알림 받는 기기 ${c.devices}대` : ''}</div>
    ${pushBtn ? `<div class="row mt">${pushBtn}</div>` : ''}
    <div class="small muted mt" style="line-height:1.6">확인 시간에 알림이 오면 눌러 주세요. 위치를 확인해 사업장이면 출근·퇴근, 등록 거래처면 직출근·직퇴근으로 자동 기록하고, 그 밖이면 직접 기록하라고 알려 드립니다. 앱이 화면에 열려 있으면 확인 간격마다 알아서 확인합니다. 자동 기록은 직접 [취소]할 때까지 유지됩니다.</div>
    <div class="small bold mt">말로 바꾸기 (누르면 입력창에 채워집니다)</div><div class="row mt" style="flex-wrap:wrap;gap:.35rem">${ex}</div></div>`;
}

/** v4.83 my AI 오늘 안내: 휴가 → 일정 → 투두 → 진행 중 PJT. 데이터는 그날 아침 기준으로 대화에 저장된다. */
// ---------- v4.91 근무 기록 카드: 오늘(기록 시계열) · 이번 주(요일별 막대) · 이번 달(10일 구간 막대) ----------
const sd = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
const hrs = min => `${((min || 0) / 60).toFixed(1)}h`;
const bar = (min, max) => `<span class="wk-bar" aria-hidden="true"><span style="width:${max > 0 ? Math.min(100, Math.round((min || 0) / max * 100)) : 0}%"></span></span>`;
const fieldChips = names => (names?.length ? `<span class="wk-field">외근 ${names.map(esc).join(', ')}</span>` : '');
const leaveTag = (leave, half) => (leave ? chip(half === 'am' ? '오전반차' : half === 'pm' ? '오후반차' : '휴가', 'ok') : '');

export function workCard(d, mid = '', open = null) {
  const head = (title, right = '') => `<div class="wk-h"><span class="card-k">근무 기록 · ${title}</span>${right}</div>`;
  if (d.scope === 'today') {
    // v4.92 장소를 누르면 그 기록의 찍힌 위치 지도가 줄 아래로 열리고, 다시 누르면 닫힌다(좌표가 있는 기록만)
    const rows = (d.entries || []).map((e, i) => {
      const geo = Number.isFinite(+e.lat) && Number.isFinite(+e.lng) && e.lat != null && e.lng != null;
      const on = geo && open === i;
      const place = geo && mid ? `<button type="button" class="wk-place" data-act="work-map" data-mid="${esc(mid)}" data-i="${i}" aria-expanded="${on}">${esc(e.place)}</button>` : esc(e.place);
      const map = on ? `<div class="sum-map punch-map wk-map" id="wkm-${esc(mid)}-${i}" data-lat="${+e.lat}" data-lng="${+e.lng}" role="img" aria-label="${esc(`${e.t} ${e.kind_name} 위치: ${e.place} 지도`)}"></div>` : '';
      return `<li class="wk-ev ${e.kind}"><span class="wk-dot" aria-hidden="true"></span><span class="wk-t tabular">${esc(e.t)}</span>
      <span class="wk-what"><b>${esc(e.kind_name)}</b> · ${place}${e.status === '확인대기' ? ' ' + chip('확인 대기', 'warn') : ''}</span>${map}</li>`;
    }).join('');
    const sum = d.open ? `현재 <b class="tabular">${hrs(d.worked)}</b> 근무 중이세요.`
      : (d.entries || []).length ? `오늘 <b class="tabular">${hrs(d.worked)}</b> 근무했습니다.` : '오늘 출퇴근 기록이 없습니다.';
    return `<div class="card wk">${head(`오늘 ${md(d.date)}`, leaveTag(d.leave, d.leave_half))}
      ${rows ? `<ol class="wk-line">${rows}</ol>` : ''}<div class="wk-sum">${sum}</div></div>`;
  }
  // v4.94 첫 근태 기록 이전 기간: 0시간을 미달처럼 보이지 않게 '앱 사용 전'으로
  const beforeNote = first => `<div class="wk-sum muted">앱 사용 전이라 기록이 없습니다${first ? ` (첫 기록 ${md(first)})` : ''}.</div>`;
  if (d.scope === 'week') {
    const rel = d.rel ?? 0;
    const label = rel === 0 ? '이번 주 ' : rel === -1 ? '지난주 ' : rel === -2 ? '지지난주 ' : '';
    const title = `${label}${md(d.mon)}~${md(d.sun)}`;
    if (d.before) return `<div class="card wk">${head(title)}${beforeNote(d.first)}</div>`;
    const max = Math.max(12 * 60, ...(d.days || []).map(x => x.net || 0));
    const rows = (d.days || []).map(x => {
      const span = x.t_in ? `${esc(x.t_in)}~${x.open ? '근무 중' : esc(x.t_out || '')}` : (x.leave ? '' : x.hol ? (x.empty ? '휴일 · 기록 없음' : '휴일') : '기록 없음');
      return `<li class="wk-row ${x.day === d.today ? 'now' : ''}"><span class="wk-d">(${esc(x.dow)})</span><span class="wk-span tabular">${span}</span>
        ${bar(x.net, max)}<span class="wk-n tabular">${hrs(x.net)}</span><span class="wk-x">${leaveTag(x.leave, x.leave_half)}${fieldChips(x.fields)}</span></li>`;
    }).join('');
    const gap = rel < 0 && d.sched && d.worked < d.sched ? ` ${chip(`${hrs(d.sched - d.worked)} 부족`, 'warn')}` : '';
    return `<div class="card wk">${head(title)}
      <ol class="wk-rows">${rows}</ol><div class="wk-sum">합계 <b class="tabular">${hrs(d.worked)}</b>${d.sched ? ` / 소정 ${hrs(d.sched)}` : ''}${gap}</div></div>`;
  }
  if (d.scope === 'month') {
    const mm = +String(d.month).slice(5, 7);
    const yy = String(d.month).slice(0, 4);
    const title = `${String(d.today || '').slice(0, 4) !== yy ? yy + '년 ' : ''}${mm}월`;
    if (d.before) return `<div class="card wk">${head(title)}${beforeNote(d.first)}</div>`;
    const max = Math.max(...(d.parts || []).map(p => p.worked || 0), 1);
    const rows = (d.parts || []).map(p => `<li class="wk-row ${p.future ? 'future' : ''}"><span class="wk-d wide">(${p.from}~${p.last ? '말일' : p.to + '일'})</span>
      ${p.future ? '<span class="wk-x muted small">예정</span>' : p.before ? '<span class="wk-x muted small">앱 사용 전</span>' : `${bar(p.worked, max)}<span class="wk-n tabular">${hrs(p.worked)}</span>
      <span class="wk-x small">${p.days}일 근무${p.leave_days ? ` · 휴가 ${p.leave_days}일` : ''}${p.fields?.length ? ' · ' : ''}${fieldChips(p.fields)}</span>`}</li>`).join('');
    const right = d.this === false ? '' : `<span class="small muted">${md(d.today)}까지</span>`;
    return `<div class="card wk">${head(title, right)}
      <ol class="wk-rows">${rows}</ol><div class="wk-sum">${d.this === false ? `${mm}월` : '이번 달'} 합계 <b class="tabular">${hrs(d.worked)}</b></div></div>`;
  }
  if (d.scope === 'short') {
    // v4.94 소정 미달 주: 주별 실근무/소정 막대. 앱 사용 전·기록 없음 주는 판정하지 않는다(소정은 휴일·휴가를 뺀 값).
    const ws = d.weeks || [];
    const max = Math.max(...ws.map(w => Math.max(w.worked || 0, w.sched || 0)), 1);
    const tag = w => w.status === 'short' ? chip(`${hrs(w.sched - w.worked)} 부족`, 'warn') : w.status === 'ok' ? chip('충족', 'ok')
      : w.status === 'current' ? chip('진행 중', '') : '';
    const rows = ws.map(w => {
      const quiet = w.status === 'before' || w.status === 'none';
      return `<li class="wk-row wk-wk ${w.status}"><span class="wk-d wide tabular">${sd(w.mon)}~${sd(w.sun)}</span>
        ${quiet ? `<span class="wk-x muted small">${w.status === 'before' ? '앱 사용 전' : '기록 없음'}</span>`
        : `${bar(w.worked, max)}<span class="wk-n tabular">${hrs(w.worked)}</span><span class="wk-x small"><span class="muted">소정 ${hrs(w.sched)}</span>${tag(w)}</span>`}</li>`;
    }).join('');
    const n = d.short || 0;
    const sum = n ? `소정근로시간을 못 채운 주가 <b>${n}주</b> 있습니다.` : '지난 주들 가운데 소정근로시간을 못 채운 주는 없습니다.';
    const note = ws.some(w => w.status === 'before') ? `<div class="small muted mt">앱 사용 전 주${d.first ? `(첫 기록 ${md(d.first)} 이전)` : ''}는 판정하지 않습니다.</div>` : '';
    return `<div class="card wk">${head(`소정 미달 주 · ${md(d.from)}부터`)}
      <ol class="wk-rows">${rows}</ol><div class="wk-sum">${sum}</div>${note}</div>`;
  }
  return '<div class="card">근무 기록을 표시할 수 없습니다.</div>';
}

function briefCard(b, mid) {
  const who = `${esc(b.name || '')}${b.rank ? ' ' + esc(b.rank) : ''}님`;
  const day = b.date ? `${+b.date.slice(5, 7)}월 ${+b.date.slice(8, 10)}일(${esc(b.dow || '')})` : '오늘';
  const sec = (title, body, act = '') => `<div class="br-sec"><div class="br-h"><b>${title}</b>${act}</div>${body}</div>`;
  const leave = (b.leaves || []).map(l => `<div class="br-leave ${l.pending ? 'pending' : ''}"><b>${esc(l.label)}</b>${l.time ? ` <span class="small">${esc(l.time)}</span>` : ''}${l.pending ? ' ' + chip('승인 대기', 'warn') : ''}</div>`).join('');
  const lead = b.off ? `${day}, 오늘은 휴가입니다. 편히 쉬세요, ${who}.`
    : (b.leaves || []).length ? `${day}, ${who}. 오늘은 휴가가 있는 날입니다.` : `${day}, 좋은 하루 시작하세요, ${who}.`;
  const sched = (b.schedule || []).length
    ? (b.schedule || []).map(e => `<div class="br-row"><span class="br-t num">${esc(e.time)}</span><span class="grow">${esc(e.title)}${e.place ? ` <span class="muted">· ${esc(e.place)}</span>` : ''}</span></div>`).join('')
      + (b.schedule_count > b.schedule.length ? `<div class="small muted">외 ${b.schedule_count - b.schedule.length}건</div>` : '')
    : '<div class="small muted">오늘 일정이 없습니다.</div>';
  const todo = (b.todos || []).length
    ? (b.todos || []).map(t => `<div class="br-row"><span class="br-dot ${t.late ? 'late' : t.today ? 'today' : ''}" aria-hidden="true"></span><span class="grow">${esc(t.title)}${t.from ? ` <span class="muted">· ${esc(t.from)} 지시</span>` : ''}</span><span class="small ${t.late ? 'br-late' : 'muted'}">${t.late ? '지남 ' : ''}${esc(/^\d{4}-\d\d-\d\d$/.test(t.due || '') ? md(t.due) : t.due || '')}</span></div>`).join('')
      + (b.todo_count > b.todos.length ? `<div class="small muted">외 ${b.todo_count - b.todos.length}개</div>` : '')
    : '<div class="small muted">남은 투두가 없습니다.</div>';
  const pjt = (b.pjts || []).map(p => `<button class="br-pjt" data-act="page" data-id="pjt" data-pid="${esc(p.id)}">
      <span class="grow" style="min-width:0"><span class="bold trunc block">${esc(p.title)}</span>
      <span class="small muted">${esc(p.role || '')} · ${esc(p.phase || '')} · 예산 <span class="${p.warn ? 'br-late' : ''}">${p.pct}%</span></span></span>
      <span class="br-chips">${p.approvals ? chip(`승인 대기 ${p.approvals}`, 'warn') : ''}${p.late_tasks ? chip(`지난 할일 ${p.late_tasks}`, 'bad') : ''}${p.my_tasks ? chip(`내 할일 ${p.my_tasks}`) : ''}</span></button>`).join('');
  return `<div class="card brief" style="width:min(34rem,100%)"><div class="card-k">오늘 안내</div><div class="bold">${lead}</div>
    ${leave ? `<div class="br-leaves mt">${leave}</div>` : ''}
    ${sec('📅 오늘 일정', sched + monthHtml(mid), ` <button class="btn tiny" data-act="bm-toggle" data-mid="${esc(mid)}" aria-expanded="${monthOpen(mid)}">캘린더 ${monthOpen(mid) ? '▴' : '▾'}</button>`)}
    ${sec(`✅ 투두 <span class="muted small">${b.todo_count || 0}개 남음</span>`, todo)}
    ${(b.pjts || []).length ? sec('📁 진행 중 PJT', `<div class="col" style="gap:.35rem">${pjt}</div>`) : ''}
    <div class="small muted mt">출퇴근·휴가·연장은 말로 요청하세요(예: 퇴근할게요 · 내일 오후 반차). 전체 명령은 /도움말</div></div>`;
}
