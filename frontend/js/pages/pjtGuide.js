/**
 * PJT 방 사용 방법(설명서) — my AI 의 '사용 방법 예시'처럼, 이 방에서 무엇을 처리하는지 기능별로 보여 준다.
 * - 공유 대화방에 글을 남기지 않는다(나에게만 보임). 처음 들어온 방에서 한 번 자동으로 열리고, [사용 방법]·/도움말 로 다시 연다.
 * - 기능마다 설명 · 예시 입력([입력해 보기] = 입력창에 채우기, 보내지는 않음) · 내 역할로 가능한지(권한표 기준)를 함께 보여 준다.
 * 구현 시점: Phase 5
 */
import { esc } from '../core/util.js';

const LV = { none: 0, read: 1, propose: 2, approve: 3 };
const SEEN = uid => `wh_pjt_guide_${uid}`;

/** 기능 설명 목록. need = [영역, 필요 수준] (없으면 투입 인력 누구나) */
function topics(d) {
  const quant = d.stage_type === 'quant';
  return [
    { id: 'chat', icon: '💬', title: '대화 · 스레드', need: null,
      body: '이 방의 글은 이 프로젝트에 투입된 사람끼리만 봅니다(소유자·전사 관리자는 대화만 참여). 주제별로 나눠 이야기하려면 서브 스레드를 만드세요. 말풍선에 마우스를 올리면 [할일로 등록]이 나타납니다.',
      ex: [['/스레드 인프라 기술 논의', '서브 스레드 만들기']] },
    { id: 'task', icon: '✅', title: '할일(칸반)', need: ['pjt', 'propose'],
      body: '할일을 등록하면 카드가 올라오고 오른쪽 칸반(할일·진행중·완료)에 반영됩니다. 담당자는 투입 인력만 지정할 수 있고, 카드의 [진행 시작]·[완료 처리]로 상태를 바꿉니다(담당자 본인은 권한과 관계없이 가능).',
      ex: [['/할일 @박지훈 배포 체크리스트 작성 ~12/20', '담당·마감 지정'], ['/할일 회의록 정리 ~내일', '담당 없이 등록']] },
    { id: 'order', icon: '🧾', title: '발주 · 구매 계획', need: ['budget', 'propose'],
      body: '발주를 요청하면 결재 카드가 올라오고, PM이 [승인]하면 예산 원장에서 차감됩니다(잔여보다 크면 승인 불가, 항목이 처음 80%를 넘으면 경고). 등록 때 넣은 구매 계획(주요 장비·품목)은 오른쪽 패널에서 [발주 요청]으로 바로 올릴 수 있고, 품목명이 같으면 자동으로 연결되어 완료 결산에 계획 대비 실제로 집계됩니다. 입고되면 [입고 처리].',
      ex: [['/발주 개발 서버 2 6500000', '품목 · 수량 · 단가(원)']] },
    quant
      ? { id: 'stage', icon: '📈', title: '정량형 실적 입력', need: ['pjt', 'propose'],
        body: `이 프로젝트는 정량형입니다(${esc(d.project.metric?.metric || '')} 목표 ${d.project.metric?.target ?? ''}${esc(d.project.metric?.unit || '')}). 오른쪽 '정량형 · 실적'에 누적 실적을 숫자로 입력하면 달성률이 갱신되고 방에 기록됩니다. 완료 조건은 실적 ≥ 목표입니다.`, ex: [] }
      : { id: 'stage', icon: '🚩', title: '단계 전환(게이트)', need: ['pjt', 'propose'],
        body: '현재 단계를 마치면 단계 전환을 제안합니다. 미완료 할일 · 입고 대기 발주 · 예산 80% 초과를 점검한 카드가 올라오고, PM이 승인(미충족이면 조건부 승인·이월 기록)하거나 보완을 요청합니다.',
        ex: [['/단계', '단계 전환 제안']] },
    { id: 'doc', icon: '📎', title: '증빙 문서', need: null,
      body: '견적서·계약서·회의록·검수확인서 같은 파일을 대화창에 끌어다 놓거나 [📎 문서]로 고르면 업로드 창이 열립니다. 문서 제목을 적고 [업로드]하면 방에 문서 카드가 올라갑니다. 문서는 서버 안에서 텍스트(md)로 바꾸고(PDF·DOCX·PPTX·XLSX, 표·제목 유지), AI 처리를 켜 두면 그 텍스트 앞부분을 300자로 자동 요약해 카드에 붙입니다. 파일 원문은 AI 로 보내지 않고, 요약할 때 텍스트 앞부분만 외부 AI(소유자가 설정한 AI 연결)로 전송되므로 민감한 문서는 AI 처리를 끄고 올리세요(md 만). 스캔 PDF·사진은 글자를 뽑지 않습니다(AI OCR 사용 안 함). 형식: PDF·DOCX·PPTX·XLSX·TXT·MD·PNG·JPG·WEBP, 20MB 이하.', ex: [] },
    { id: 'agent', icon: '🤖', title: '@에이전트', need: null,
      body: '부를 때만 답합니다. 할일·예산·결재 현황은 바로 요약하고, "할일 등록"·"발주 올려줘"는 제안 카드만 만듭니다. 제안은 PM이 [승인]해야 실제로 등록됩니다. 내 역할이 볼 수 없는 영역은 "권한 차단"으로 안내합니다.',
      ex: [['@에이전트 예산 소진 현황 알려줘', '읽기(요약)'], ['@에이전트 할일 현황 알려줘', '읽기(요약)'], ['@에이전트 로그 수집기 점검 할일 등록해줘 ~12/10', '쓰기 → 제안 카드']] },
    { id: 'panel', icon: '📊', title: '오른쪽 정보 패널', need: null,
      body: '승인 대기(발주·제안·단계 전환), 프로젝트 정보, 예산(결의 비율 배분과 소진율, 눈금 = 80%), 구매 계획, 구매/발주 현황, 투입 인력(투입율·M/M·인건비), 칸반, 내 권한과 권한 그룹표를 봅니다. 좁은 화면에서는 위의 [정보] 버튼으로 엽니다.', ex: [] },
    { id: 'close', icon: '🏁', title: '등록 · 완료', need: null,
      body: '새 프로젝트는 PJT등록 탭에서 예산 결의서를 상신하고 결재가 끝나면 방이 열립니다. 끝난 프로젝트는 PM이 PJT완료 탭에서 완료 조건 점검 · 정산 · 완료 보고를 상신하고, 승인되면 이 방은 읽기 전용으로 보관됩니다.', ex: [] },
  ];
}

function canDo(d, need) {
  if (d.readonly) return { ok: false, why: d.project.closed ? '완료된 프로젝트(읽기 전용)' : '투입 인력이 아님(대화만 가능)' };
  if (!need) return { ok: true, why: '' };
  const [srv, lv] = need, mine = d.perm_codes?.[srv] || 'none';
  return LV[mine] >= LV[lv] ? { ok: true, why: '' } : { ok: false, why: `${d.servers[srv]} ${lv === 'approve' ? '승인' : '제안'} 권한 필요` };
}

export function shouldAutoOpen(uid) {
  try { if (localStorage.getItem(SEEN(uid))) return false; localStorage.setItem(SEEN(uid), '1'); return true; } catch { return false; }
}

export function guideHtml(d, focus) {
  const list = topics(d);
  const role = d.my_role ? `${d.my_role}${d.my_group && d.my_group !== d.my_role ? ` · 권한 그룹 ${d.my_group}` : ''}` : '열람(투입 인력 아님)';
  const nav = list.map(t => `<button class="chipbtn ${focus === t.id ? 'on' : ''}" data-act="pjt-guide-topic" data-id="${t.id}">${t.icon} ${esc(t.title)}</button>`).join('');
  const shown = focus ? list.filter(t => t.id === focus) : list;
  const card = t => {
    const c = canDo(d, t.need);
    const ex = t.ex.map(([cmd, note]) => `<div class="g-ex"><code>${esc(cmd)}</code><span class="small muted">${esc(note)}</span>
      ${c.ok && d.can_chat ? `<button class="btn tiny" data-act="pjt-try" data-cmd="${esc(cmd)}">입력해 보기</button>` : ''}</div>`).join('');
    return `<div class="g-card"><div class="row" style="justify-content:space-between"><b>${t.icon} ${esc(t.title)}</b>
      <span class="chip ${c.ok ? 'ok' : 'bad'}">${c.ok ? '내 역할로 가능' : esc(c.why)}</span></div>
      <div class="small mt">${t.body}</div>${ex ? `<div class="mt">${ex}</div>` : ''}</div>`;
  };
  return `<section class="pjt-guide" aria-label="PJT 방 사용 방법"><div class="row" style="justify-content:space-between">
      <div><b>이 방에서 할 수 있는 일</b> <span class="small muted">· 나에게만 보이는 설명서 · 내 역할 ${esc(role)}</span></div>
      <button class="btn" data-act="pjt-guide" data-esc="1" aria-label="사용 방법 닫기">닫기</button></div>
    <div class="chips mt"><button class="chipbtn ${focus ? '' : 'on'}" data-act="pjt-guide-topic" data-id="">전체</button>${nav}</div>
    <div class="g-list">${shown.map(card).join('')}</div>
    <div class="small muted mt">[입력해 보기]는 입력창에 예시를 채우기만 합니다. 내용을 고친 뒤 [전송]하면 방에 올라갑니다. 다시 보려면 [사용 방법] 또는 /도움말.</div></section>`;
}
