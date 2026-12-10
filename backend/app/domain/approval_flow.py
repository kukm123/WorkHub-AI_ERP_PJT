"""
결재선 생성(기안 → 팀장 검토 → 재무 결재), 상태 전이(결재 중·승인·반려·회수), 문서번호.
승인 완료 후속 처리(PJT 개설·완료 정산)는 서비스가 한다(853~896, 1620~1630행).
구현 시점: Phase 5
"""
KIND_NAME = {"reg": "예산 결의서", "close": "프로젝트 완료 보고서"}
PREFIX = {"reg": "BR", "close": "CR"}
LIVE = "결재 중"


def doc_no(kind: str, year: str, existing: list) -> str:
    pre = f"{PREFIX[kind]}-{year}-"
    n = max([int(d["no"][len(pre):]) for d in existing if str(d.get("no", "")).startswith(pre)] or [400])
    return f"{pre}{n + 1:04d}"


def build_line(drafter: str, leader: str | None, finance: str | None, at: str) -> list:
    """기안자 본인과 겹치는 결재 단계는 빼고, 같은 사람이 두 단계면 한 번만 결재한다(마지막 역할로)."""
    line = [{"uid": drafter, "role": "기안", "status": "상신", "at": at}]
    steps = [(u, r) for u, r in ((leader, "팀장 검토"), (finance, "재무 결재")) if u and u != drafter]
    if len(steps) == 2 and steps[0][0] == steps[1][0]:
        steps = [(steps[0][0], "팀장 검토·재무 결재")]
    line += [{"uid": u, "role": r, "status": "대기", "at": None} for u, r in steps]
    return line


APPROVER_MAX, NOTIFY_MAX = 5, 10


def build_custom(drafter: str, approvers: list, at: str) -> list:
    """사용자가 조직도에서 고른 결재자(순서대로). 결재자가 둘 이상이면 '결재 1·2…'."""
    line = [{"uid": drafter, "role": "기안", "status": "상신", "at": at}]
    many = len(approvers) > 1
    line += [{"uid": u, "role": f"결재 {i}" if many else "결재", "status": "대기", "at": None} for i, u in enumerate(approvers, 1)]
    return line


def line_errors(drafter: str, approvers, notify, active: set, solo: bool = False) -> list:
    """solo(수퍼관리자 기안, v4.67): 결재자 0명 허용 → 상신 즉시 단독 확정."""
    if not isinstance(approvers, list) or not isinstance(notify, list):
        return ["결재선 형식이 올바르지 않습니다."]
    e = []
    if not (0 if solo else 1) <= len(approvers) <= APPROVER_MAX:
        e.append(f"결재자를 1~{APPROVER_MAX}명 지정하세요.")
    if len(notify) > NOTIFY_MAX:
        e.append(f"통보 대상은 {NOTIFY_MAX}명까지입니다.")
    allp = approvers + notify
    if any(u not in active for u in allp):
        e.append("결재선에 재직 중이 아닌 사람이 있습니다.")
    if drafter in allp:
        e.append("기안자 본인은 결재·통보 대상에 넣을 수 없습니다.")
    if len(set(allp)) != len(allp):
        e.append("같은 사람을 결재·통보에 중복으로 넣을 수 없습니다.")
    return e


def pending(line: list):
    return next((s for s in line if s["status"] == "대기"), None)


def decide(line: list, uid: str, ok: bool, at: str, note: str = "", override: bool = False) -> tuple[list, str]:
    """현재 차례 결재자만 처리. 반환: (새 결재선, 문서 상태).
    override(수퍼관리자 전결, v4.67): 차례가 아니어도 처리한다. 승인이면 남은 단계를 모두 '전결'로 승인, 반려면 지금 단계를 반려."""
    cur = pending(line)
    if not cur or (cur["uid"] != uid and not override):
        raise PermissionError("지금 결재 차례가 아닙니다.")
    out = [dict(s) for s in line]
    if cur["uid"] != uid:
        tag = "수퍼관리자 전결" + (f" · {note}" if note else "")
        for s in out:
            if s["status"] == "대기":
                s.update(status="승인" if ok else "반려", at=at, note=tag, by=uid)
                if not ok:
                    break
        return out, ("승인" if ok else "반려")
    step = next(s for s in out if s["status"] == "대기")
    step.update(status="승인" if ok else "반려", at=at, note=note)
    if not ok:
        return out, "반려"
    return out, (LIVE if pending(out) else "승인")
