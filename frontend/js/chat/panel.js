/**
 * 우측 정보 패널: 오늘 근태, 이번 주, 휴가 잔여, 신청 내역. 일정·경비는 대화와 캘린더근태 탭, 업무 기록은 대화(/업무 /일보).
 * 데이터는 근태 API 에서 읽는다(서버가 정본).
 * 구현 시점: Phase 2
 */
import { get } from '../core/api.js';
import { sync } from '../core/clock.js';
import { hh, hm, md } from '../core/dates.js';
import { chip, esc, leaveName, skel } from '../core/util.js';

export const state = { day: null, week: null, bal: null, ot: [], lv: [], ai: null };

export async function load() {
  const day = await get('/attendance/day');
  sync(day.server_now);
  const [week, bal, ot, lv, ai] = await Promise.all([get('/attendance/week'), get('/leaves/balance'), get('/ot-requests'), get('/leaves'), get('/bot/usage')]);
  Object.assign(state, { day, week, bal, ot, lv, ai });
}

function bar(pct) {
  const n = Math.max(0, Math.min(100, Number(pct) || 0));
  return `<div class="track"><div class="fill ${n <= 20 ? 'warn' : ''}" style="width:${n}%"></div></div>`;
}

function aiBox(a) {
  if (!a) return '';
  if (!a.enabled) return `<div class="small">${chip('AI 미연결')} 일반 챗봇으로 답합니다.</div>`;
  const inn = Number(a.in_limit || 0).toLocaleString('ko-KR');
  const out = Number(a.out_limit || 0).toLocaleString('ko-KR');
  return `<div class="small tabular mb">오늘 AI <span class="muted">(${esc(a.model || '')})</span> 입력 <b>${a.in_pct}%</b> · 출력 <b>${a.out_pct}%</b> ${a.limited ? chip('한도 초과 · 일반 챗봇', 'warn') : ''}</div>
    <div class="small muted">입력 잔여</div>${bar(a.in_pct)}
    <div class="small muted mt">출력 잔여</div>${bar(a.out_pct)}
    <div class="small muted mt">하루 입력 ${inn} · 출력 ${out} 토큰입니다(/명령어는 제외). 둘 중 하나라도 모두 쓰면 나에게만 일반 챗봇으로 바뀌고, 매일 0시(KST)에 100%로 돌아옵니다.</div>`;
}

/** 헤더용 잔여 비율(입력 100% · 출력 100%). 오른쪽 정보 패널이 숨는 화면(모바일·태블릿)에서 보인다. 누르면 정보 패널. */
export function aiBadge() {
  const a = state.ai;
  if (!a) return '';
  if (!a.enabled) return `<button class="chip ai-cnt" data-act="chat-drawer" data-side="right" title="AI 미연결 · 일반 챗봇">AI 미연결</button>`;
  const low = a.in_pct <= 20 || a.out_pct <= 20;
  const tone = a.limited || a.in_pct === 0 || a.out_pct === 0 ? 'bad' : low ? 'warn' : '';
  const label = `입력 ${a.in_pct}% · 출력 ${a.out_pct}%`;
  return `<button class="chip ai-cnt tabular ${tone}" data-act="chat-drawer" data-side="right" title="오늘 AI 잔여 ${label} (입력 ${Number(a.in_limit || 0).toLocaleString('ko-KR')} · 출력 ${Number(a.out_limit || 0).toLocaleString('ko-KR')} 토큰, 매일 0시 초기화)" aria-label="오늘 AI 잔여 ${label}">${label}</button>`;
}

export function html(open) {
  const { day: d, week: w, bal: b, ot, lv } = state;
  if (!d) return `<aside class="m-right ${open ? 'open' : ''}" aria-label="정보"><div class="sec">${skel(3, 'list')}</div><div class="sec">${skel(2, 'list')}</div><div class="sec">${skel(3, 'list')}</div></aside>`;
  const sec = (t, body) => `<div class="sec"><h3>${t}</h3>${body}</div>`;
  const live = d.punches.filter(p => p.status !== '취소' && p.status !== '반려');
  const ins = live.filter(p => p.kind === 'in' || p.kind === 'dirIn'), outs = live.filter(p => p.kind === 'out' || p.kind === 'dirOut');
  // 오늘 기록 목록: 자동 기록(A안)은 '자동' 표시와 [취소](본인이 취소할 때까지 유지)
  const plist = d.punches.map(p => `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><span class="tabular">${hm(p.t)} ${esc(p.kind_name)}${p.auto ? ' ' + chip('자동') : ''}${p.fix ? ' ' + chip('퇴근 정정') : ''}${p.client ? ' · ' + esc(p.client) : ''}</span>
    ${p.status === '취소' ? chip('취소') : p.auto && p.status !== '반려' ? `<button class="btn tiny" data-act="auto-cancel" data-id="${esc(p.id)}" data-confirm="${hm(p.t)} 자동 ${esc(p.kind_name)} 기록을 취소할까요? (기록은 '취소'로 남고 근무 산정에서 빠집니다)">취소</button>` : chip(p.status, p.status === '반려' ? 'bad' : p.status === '확인대기' ? 'warn' : 'ok')}</div>`).join('');
  const openIn = d.open && (d.open.kind === 'in' || d.open.kind === 'dirIn') ? d.open : null;
  const inPunch = ins[0] || openIn;
  const inText = inPunch ? (inPunch.t.slice(0, 10) === d.date ? hm(inPunch.t) : `${md(inPunch.t.slice(0, 10))} ${hm(inPunch.t)}`) : '-';
  const carried = openIn && openIn.t.slice(0, 10) !== d.date ? `<div class="small mt">${md(openIn.t.slice(0, 10))} ${hm(openIn.t)} ${esc(openIn.kind_name)} 이후 퇴근이 없습니다.</div>` : '';
  const row = w.rows.find(r => r.day === d.date);
  const elapsed = openIn && d.server_now ? Math.max(0, Math.round((Date.parse(d.server_now) - Date.parse(openIn.t)) / 60000)) : 0;
  const worked = row && row.net ? hh(row.net) : (openIn && elapsed ? hh(elapsed) : '-');
  const pct = Math.min(100, Math.round(w.worked / w.threshold_min * 100));
  const reqs = ot.slice(0, 3).map(r => `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><span>${md(r.date)} 연장 ${r.from}~${r.to}</span>${chip(r.status, r.status === '승인' ? 'ok' : r.status === '반려' ? 'bad' : r.status === '취소' ? '' : 'warn')}</div>`).join('')
    + lv.slice(-3).reverse().map(l => {
      const stt = l.status || '승인';
      return `<div class="row small" style="justify-content:space-between;flex-wrap:nowrap"><span>${md(l.date)} ${esc(leaveName(l))}</span>${chip(stt === '대기' ? '대기' : stt, stt === '승인' ? 'ok' : stt === '반려' ? 'bad' : stt === '취소' ? '' : 'warn')}</div>`;
    }).join('');
  return `<aside class="m-right ${open ? 'open' : ''}" aria-label="정보">
    ${sec('오늘 근태', `<div class="cols3 tc"><div><div class="small muted">출근</div><div class="bold tabular">${inText}</div></div><div><div class="small muted">퇴근</div><div class="bold tabular">${outs.length ? hm(outs.at(-1).t) : '-'}</div></div><div><div class="small muted">근무</div><div class="bold tabular">${worked}</div></div></div>
      <div class="small muted mt">${esc(d.site?.name || '사업장 미등록')} ·${esc(d.regime.name)}${d.open ? ' · ' + chip('근무 중', 'ok') : ''}${openIn?.time_only ? ' · 시간만 기록' : ''}</div>${carried}${plist ? `<div class="col mt">${plist}</div>` : ''}`)}
    ${sec('이번 주', `<div class="small tabular mb">실근무 ${hh(w.worked)} / 소정 ${hh(w.sched)}${w.ot_min ? ' · 초과 ' + hh(w.ot_min) : ''}</div><div class="track"><div class="fill ${w.ot_min ? 'warn' : ''}" style="width:${pct}%"></div></div>`)}
    ${sec('휴가', `<div class="small">연차 잔여 <b>${b.annual_left.toFixed(2)}일</b>${b.annual_debt ? ' ' + chip('선사용 ' + b.annual_debt + '일', 'warn') : ''}</div><div class="small">보상휴가 잔여 <b>${b.comp_balance.toFixed(1)}시간</b></div>`)}
    ${sec('신청 내역', reqs || '<div class="muted small">신청 내역이 없습니다.</div>')}
    ${sec('my AI 사용량', aiBox(state.ai))}
    ${sec('일정 · 경비 · 수행 업무', `<div class="small muted">일정·투두는 대화로 등록·조회하고 [캘린더근태] 탭에서 봅니다. 경비는 [경비] 버튼이나 한 줄 입력으로 담습니다. 업무 기록·일일 업무보고는 /업무 · /일보 (또는 '오늘 한 업무 기록해 줘')로 초안을 고쳐 저장하고, '업무 기록 보여줘'로 봅니다.</div>`)}
  </aside>`;
}
