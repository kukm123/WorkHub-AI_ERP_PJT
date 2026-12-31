"""
전자결재: 예산 결의서(reg)·완료 보고서(close) 상신 → 팀장 검토 → 재무 결재. 승인·반려·회수.
- 결재선: 기안자 조직(상위 포함)의 조직장(head) → 없으면 그 조직을 맡은 조직 관리자 → 없으면 소유자.
  재무 결재자: 설정(rules/approval.finance) → 없으면 '재무' 조직의 전사 관리자 → 없으면 소유자.
- 결재는 현재 차례인 본인만 할 수 있다(서버에서 차단). 최종 승인 시 후속 처리(PJT 개설 / 완료 정산)를 같은 트랜잭션으로 한다.
구현 시점: Phase 5
"""
from app.audit import record
from app.domain import approval_flow as AF
from app.domain import budget as B
from app.domain import close_check as C
from app.domain.dates import add_days, add_months, is_date
from app.domain.perms import role_error
from app.domain import phase_gate as G
from app.domain.regime import chain
from app.errors import bad_request, conflict, forbidden, not_found, unprocessable
from app.services import project_service as P
from app.services.settings_service import labor_cfg, load_cfg, pjt_kinds


def _active(ctx):
    return {u["id"]: u for u in ctx.repo.find("users") if u["status"] == "active"}


def leader_of(ctx, uid) -> str | None:
    users, cfg = _active(ctx), load_cfg(ctx.repo)
    me = users.get(uid) or ctx.repo.get("users", uid) or {}
    orgs = chain(cfg, (me.get("hr") or {}).get("org"))
    for o in orgs:
        h = o.get("head")
        if h and h != uid and h in users:
            return h
    for o in orgs:
        for u in users.values():
            if u["role"] == "org_admin" and u["id"] != uid and o["id"] in (u.get("scope") or []):
                return u["id"]
    return next((u["id"] for u in users.values() if u["role"] == "owner"), None)


def finance_of(ctx) -> str | None:
    users, cfg = _active(ctx), load_cfg(ctx.repo)
    f = (ctx.repo.get("rules", "approval") or {}).get("finance")
    if f in users:
        return f
    fin = {o["id"] for o in cfg["orgs"] if "재무" in o.get("name", "")}
    hit = next((u["id"] for u in users.values() if u["role"] in ("admin", "owner") and (u.get("hr") or {}).get("org") in fin), None)
    return hit or next((u["id"] for u in users.values() if u["role"] == "owner"), None)


def line_preview(ctx, user) -> dict:
    """추천 결재선: 결재 = 기안자 조직(상위 포함)의 조직장(없으면 담당 조직 관리자 → 소유자), 통보 = 재무 담당.
    화면에서 조직도로 바꿀 수 있다."""
    nm = P.names(ctx)
    lead, fin = leader_of(ctx, user["id"]), finance_of(ctx)
    approvers = [u for u in [lead] if u and u != user["id"]] or [u for u in [fin] if u and u != user["id"]]
    notify = [u for u in [fin] if u and u != user["id"] and u not in approvers]
    person = lambda u: {"uid": u, "name": nm.get(u, u)}
    return {"approvers": [person(u) for u in approvers], "notify": [person(u) for u in notify]}


def resolve_line(ctx, user, line: dict | None):
    """화면이 보낸 결재선 검증. 없으면 None(예전 방식: 팀장 검토 → 재무 결재)."""
    if line is None:
        return None
    approvers, notify = line.get("approvers", []), line.get("notify", [])
    solo = P.is_super(user)
    if solo and isinstance(approvers, list) and isinstance(notify, list):   # 소유자: 본인은 결재선에서 빼고, 결재자 0명이면 단독 확정(v4.67)
        approvers, notify = [u for u in approvers if u != user["id"]], [u for u in notify if u != user["id"]]
    errs = AF.line_errors(user["id"], approvers, notify, set(_active(ctx)), solo)
    if errs:
        raise unprocessable(" ".join(errs), "line_invalid")
    return approvers, notify


def _view(ctx, d, nm=None):
    nm = nm or P.names(ctx)
    return {**d, "drafter_name": nm.get(d["drafter"], d["drafter"]), "kind_name": AF.KIND_NAME[d["kind"]],
            "line": [{**s, "name": nm.get(s["uid"], s["uid"])} for s in d["line"]],
            "notify": [{**n, "name": nm.get(n["uid"], n["uid"])} for n in d.get("notify") or []]}


def inbox(ctx, user) -> dict:
    nm, uid = P.names(ctx), user["id"]
    docs = ctx.repo.find("approvals", order_by="at", desc=True)
    mine = [_view(ctx, d, nm) for d in docs if d["drafter"] == uid]
    todo = [_view(ctx, d, nm) for d in docs if d["status"] == AF.LIVE
            and ((AF.pending(d["line"]) or {}).get("uid") == uid or P.is_super(user))]       # 소유자는 모든 결재 중 문서를 전결할 수 있다
    done = [_view(ctx, d, nm) for d in docs if d["drafter"] != uid and any(s["uid"] == uid and s["status"] in ("승인", "반려") for s in d["line"][1:])]
    notify = [_view(ctx, d, nm) for d in docs if any(n["uid"] == uid for n in d.get("notify") or [])]
    return {"mine": mine, "todo": todo, "done": done[:30], "notify": notify[:50]}


def get_doc(ctx, did, user) -> dict:
    d = ctx.repo.get("approvals", did)
    if not d:
        raise not_found("결재 문서를 찾을 수 없습니다.")
    if user["id"] not in {s["uid"] for s in d["line"]} | {n["uid"] for n in d.get("notify") or []} and user["role"] not in P.GLOBAL:
        raise forbidden("결재선(결재·통보)에 있는 사람만 볼 수 있습니다.")
    return _view(ctx, d)


# ---------- 예산 결의 ----------
def reg_errors(ctx, user, f: dict) -> list:
    e = []
    kinds = pjt_kinds(ctx.repo)
    if not f.get("kind"):
        e.append("프로젝트 구분을 고르세요.")
    elif f["kind"] not in kinds:
        e.append("프로젝트 구분이 목록에 없습니다(관리자가 바꿨을 수 있습니다). 다시 고르세요.")
    name = (f.get("name") or "").strip()
    if not name:
        e.append("프로젝트명을 입력하세요.")
    elif len(name) > 60:
        e.append("프로젝트명은 60자까지 입력할 수 있습니다.")
    if f.get("auto"):
        for key, label in (("out_cost", "외주비"), ("etc_cost", "기타비용")):
            v = f.get(key, 0)
            if not isinstance(v, int) or v < 0 or v > 1_000_000_000_000:
                e.append(f"{label}는 0원 이상, 1조 원 이하로 입력하세요.")
        if not e and isinstance(f.get("amounts"), dict) and B.total_of(f) < 1:
            e.append("총 투입 비용이 0원입니다. 인력 인건비·구매 계획·외주비·기타비용 중 하나 이상을 넣으세요.")
    elif not isinstance(f.get("budget"), int) or not (1 <= f["budget"] <= 100000):
        e.append("총 예산(백만원)은 1 이상 정수로 입력하세요.")
    if not isinstance(f.get("months"), int) or not (1 <= f["months"] <= 60):
        e.append("기간(개월)은 1~60 사이로 입력하세요.")
    if f.get("start") and not is_date(f["start"]):
        e.append("착수일 형식이 올바르지 않습니다.")
    e += G.stage_errors(f.get("stage"))
    if not f.get("auto"):
        e += B.split_errors(f.get("split") or {})
    people, users, seen = f.get("people") or [], _active(ctx), set()
    if not any(x.get("uid") != user["id"] for x in people) and not P.is_super(user):     # 수퍼관리자는 혼자(PM) 등록 가능(v4.67)
        e.append("투입 인력을 한 명 이상 선택하세요.")
    for x in people:
        uid = x.get("uid")
        if uid not in users or uid in seen:
            e.append("투입 인력 목록을 확인하세요(중복·비활성 사용자는 넣을 수 없습니다).")
            break
        re_ = role_error(x.get("role"))
        if re_:
            e.append(f"{users[uid]['name']}: {re_}")
            break
        rt = x.get("rate")
        if rt is not None and (not isinstance(rt, (int, float)) or not (0.05 <= rt <= 1)):
            e.append(f"{users[uid]['name']}: 투입율은 5~100% 사이로 입력하세요.")
            break
        seen.add(uid)
    roles = [x.get("role", "").strip() for x in people] + ([] if user["id"] in seen else ["PM"])   # 기안자를 빼면 기안자가 PM
    if roles.count("PM") != 1:
        e.append("PM은 한 명만 지정하세요.")
    if not e and f.get("auto") and f.get("amounts"):
        alloc = {k: int(f["amounts"].get(k, 0)) for k, _ in B.AUTO_ITEMS}
        e += B.purchase_errors(f.get("purchases") or [], alloc)
    elif not e and f.get("split") and isinstance(f.get("budget"), int) and not B.split_errors(f["split"]):
        alloc = {r["k"]: r["alloc"] for r in B.allocate(f["budget"] * 1_000_000, f["split"])}
        e += B.purchase_errors(f.get("purchases") or [], alloc)
    return e


def cash_text(amounts: dict) -> str:
    """결의서 '실제 집행 비용' 줄: 총비용 − 내부 인건비. 외주비·재료/장비비·기타비용·제경비를 넣는다(v5.6)."""
    total = sum(int(amounts.get(k, 0)) for k, _ in B.AUTO_ITEMS)
    labor = int(amounts.get("labor", 0))
    return f"{total - labor:,}원 (총비용 {total:,}원 − 내부 인건비 {labor:,}원 · 제경비 포함)"


def _reg_fields(ctx, f):
    from app.services.staffing_service import work_text
    nm = P.names(ctx)
    start = f.get("start") or ctx.clock.today()
    end = add_days(add_months(start, f["months"]), -1)
    total = B.total_of(f)
    fields = [["사업명", P.title_of(f)], ["고객사", f.get("client") or "(미정)"], ["사업 기간", f"{start} ~ {end} ({f['months']}개월)"],
              *([["근무 형태", work_text(f["work"])]] if (f.get("work") or {}).get("mode") in ("상주", "비상주") else []),
              ["결의 금액", f"{total:,}원"], *([["실제 집행 비용", cash_text(f["amounts"])]] if f.get("amounts") else []), ["단계 구성", G.stage_label(f["stage"])],
              ["투입 인력", ", ".join(f"{nm.get(x['uid'], x['uid'])}({x['role']}{' ' + str(round(x['rate'] * 100)) + '%' if x.get('rate') else ''})" for x in f["people"])],
              ["구매/매입품", f"{len(f.get('purchases') or [])}건 · {sum(x['qty'] * x['price'] for x in f.get('purchases') or []):,}원" if f.get("purchases") else "없음"]]
    pur = f.get("purchases") or []
    plan_by = {}
    for x in pur:
        plan_by[x.get("cat", "mat")] = plan_by.get(x.get("cat", "mat"), 0) + x["qty"] * x["price"]
    rows = B.from_amounts(f["amounts"]) if f.get("amounts") else B.allocate(total, f["split"])
    note = " · 제경비 12% 고정" if f.get("amounts") else ""
    table = {"title": "예산 배분(자동 산정)" + note if f.get("amounts") else "예산 배분(결의 비율)", "head": ["예산 항목", "비율", "배정 금액", "구매 계획"],
             "rows": [[r["name"], f"{r['pct']}%", f"{r['alloc']:,}원", f"{plan_by[r['k']]:,}원" if r["k"] in plan_by else "-"] for r in rows]}
    table2 = {"title": "구매/매입품 계획(주요 장비·품목)", "head": ["품목", "수량", "단가", "금액", "예산 항목"],
              "rows": [[x["item"], f"{x['qty']:,}", f"{x['price']:,}원", f"{x['qty'] * x['price']:,}원", B.ALL_NAME.get(x.get("cat", "mat"), x.get("cat", "mat"))] for x in pur]} if pur else None
    return fields, table, table2


def _apply_auto(ctx, f: dict) -> None:
    """인건비(인력) + 매입 합계 + 외주비 + 기타비용, 제경비는 총액의 12%. 총액과 배분을 덮어쓴다."""
    from app.domain.labor import cost
    lab = labor_cfg(ctx.repo)
    people = []
    for x in f["people"]:
        rate = round(float(x["rate"]), 2) if x.get("rate") is not None else P.default_rate(x["role"])
        people.append({**x, "rate": rate, **P.monthly_of(ctx, x["uid"], lab)})
    f["people"] = people
    labor = sum(cost(x["monthly"], x["rate"] * f["months"]) for x in people)
    purchase = sum(x["qty"] * x["price"] for x in f.get("purchases") or [])
    made = B.compose(labor, purchase, int(f.get("out_cost") or 0), int(f.get("etc_cost") or 0))
    f["amounts"] = made["amounts"]
    f["budget"] = max(1, (made["total"] + 500_000) // 1_000_000) if made["total"] else 0
    for x in f.get("purchases") or []:       # 매입은 한 덩어리로 재료/장비비
        x["cat"] = "mat"


def submit_reg(ctx, user, f: dict) -> dict:
    f = {**f, "kind": (f.get("kind") or "").strip(), "name": (f.get("name") or "").strip(), "client": (f.get("client") or "").strip()[:60],
         "people": [{"uid": x.get("uid"), "role": (x.get("role") or "").strip(), "rate": x.get("rate")} for x in f.get("people") or []],
         "purchases": [{**x, "item": (x.get("item") or "").strip(), "cat": x.get("cat") or "mat"} for x in f.get("purchases") or []],
         "out_cost": int(f.get("out_cost") or 0), "etc_cost": int(f.get("etc_cost") or 0), "auto": bool(f.get("auto"))}
    if not f.get("stage"):                                          # 예전 방식(tpl 프리셋)도 받는다 → 정성형
        f["stage"] = G.stage_from_tpl(f.get("tpl") or "SI")
    if not any(x["uid"] == user["id"] for x in f["people"]):        # 기안자를 투입 인력에 넣지 않았으면 PM 으로 맨 앞에
        f["people"] = [{"uid": user["id"], "role": "PM", "rate": None}] + f["people"]
    oc, ec = f.get("out_cost"), f.get("etc_cost")
    if f["auto"] and isinstance(f.get("months"), int) and isinstance(oc, int) and isinstance(ec, int) and 0 <= oc <= 1_000_000_000_000 and 0 <= ec <= 1_000_000_000_000:
        _apply_auto(ctx, f)
    from app.services.staffing_service import clean_work
    f["work"] = clean_work({"mode": f.pop("work_mode", None) or "미지정", "site": f.pop("work_site", "") or "", "remote": f.pop("remote_ok", None)})   # v5.7d
    errs = reg_errors(ctx, user, f)
    if errs:
        raise unprocessable(" ".join(errs), "reg_invalid")
    f["stage"] = G.clean_stage(f["stage"])
    if not f.get("amounts"):                                         # 직접 비율을 보낸 예전 방식. 자동 산정은 _apply_auto 에서 이미 고정
        lab = labor_cfg(ctx.repo)
        f["people"] = [{**x, "rate": round(float(x["rate"]), 2) if x.get("rate") is not None else P.default_rate(x["role"]), **P.monthly_of(ctx, x["uid"], lab)} for x in f["people"]]
    chosen = resolve_line(ctx, user, f.pop("line", None))
    fields, table, table2 = _reg_fields(ctx, f)
    return _submit(ctx, user, "reg", f"[예산 결의] {P.title_of(f)}", f, fields, table, None, table2, labor_table(ctx, f), chosen)


def labor_table(ctx, f) -> dict:
    """인건비 산정표: 기준 월 투입금 × 투입율 × 기간(개월)."""
    from app.domain.labor import cost
    nm, rows, tot = P.names(ctx), [], 0
    for x in f["people"]:
        c = cost(x["monthly"], x["rate"] * f["months"])
        tot += c
        rows.append([nm.get(x["uid"], x["uid"]), x["role"], f"{x.get('rank') or '-'} · {x['grade']}{' (미분류)' if x.get('unknown') else ''}",
                     f"{x['monthly']:,}원", f"{round(x['rate'] * 100)}%", B.mm_text(x['rate'] * f['months']), f"{c:,}원"])
    labor = int(f["amounts"]["labor"]) if f.get("amounts") else f["budget"] * 1_000_000 * f["split"]["labor"] // 100
    rows.append(["합계", "", "", "", "", "", f"{tot:,}원"])
    return {"title": f"인건비 산정(기준 월 투입금 × 투입율 × {f['months']}개월) · 인건비 배정 {labor:,}원" + (" · 배정 초과" if tot > labor else ""),
            "head": ["이름", "역할", "직급·등급", "기준 월 투입금", "투입율", "M/M", "인건비"], "rows": rows}


def _submit(ctx, user, kind, title, payload, fields, table, pid, table2=None, table3=None, chosen=None):
    at = P.now(ctx)
    if chosen:
        line, notify = AF.build_custom(user["id"], chosen[0], at), [{"uid": u, "at": at} for u in chosen[1]]
    else:
        line, notify = AF.build_line(user["id"], leader_of(ctx, user["id"]), finance_of(ctx), at), []
    with ctx.repo.atomic():
        d = ctx.repo.add("approvals", {"kind": kind, "no": AF.doc_no(kind, at[:4], ctx.repo.find("approvals")), "title": title,
                                       "status": AF.LIVE, "drafter": user["id"], "at": at, "line": line, "notify": notify, "payload": payload,
                                       "fields": fields, "table": table, "table2": table2, "table3": table3, "pid": pid}, prefix="ap_")
        record(ctx, user, f"{AF.KIND_NAME[kind]} 상신", None, f"{d['no']} {title}")
        if not AF.pending(line):            # 결재자가 모두 본인뿐(예: 소유자 단독) → 바로 확정
            d = _finish(ctx, d, user)
    return _view(ctx, d)


# ---------- 완료 보고 ----------
def submit_close(ctx, pid, user, deliv: list, force: str, line: dict | None = None) -> dict:
    from app.services import close_service
    p = P.guard_write(ctx, pid, user)
    if P.acting_role(p, user) != "PM":
        raise forbidden("완료 보고는 이 프로젝트의 PM만 상신할 수 있습니다.")
    info = close_service.checklist(ctx, pid, user)   # 인건비 정산(오늘 기준) 반영된 숫자
    if info["live_doc"]:
        raise conflict("이미 결재 중인 완료 보고가 있습니다.")
    force = (force or "").strip()[:300]
    errs = C.ready_errors(info["checks"], deliv, force)
    if errs:
        raise unprocessable(" ".join(errs), "close_not_ready")
    chosen = resolve_line(ctx, user, line)
    force = "" if info["all_ok"] else force
    t, chk = info["total"], info["checks"]
    fields = [["프로젝트", f"{p['code']} {p['name']}"], ["사업 기간", f"{p['period']['start']} ~ {p['period']['end']}"],
              ["완료 점검", f"충족 {sum(c['ok'] for c in chk)}/{len(chk)}" + (" · 조건부(강제) 완료" if force else "")],
              ["강제 완료 사유", force or "-"], ["산출물", ", ".join(C.DELIVERABLES)],
              ["예산 정산", f"배정 {t['alloc']:,}원 · 사용 {t['spent']:,}원 · 반납 {t['left']:,}원"]]
    cs = info["cost"]
    fields.append(["총비용 · 실제 집행", f"총비용 {cs['total']:,}원(내부 인건비 {cs['labor']:,}원 포함) · 실제 집행 계획 {cs['cash']:,}원 · "
                   f"실제 집행 사용 {cs['cash_spent']:,}원(인건비 정산분 제외, 제경비 포함)"])
    pu = info["purchases"]
    if pu["rows"] or pu["extra"]:
        fields.append(["구매/매입 결산", f"계획 {pu['plan_total']:,}원 · 실제 {pu['actual_total']:,}원 · 계획 외 {pu['extra_total']:,}원"])
    table = {"title": "예산 정산(결의 비율 기준)", "head": ["항목", "배분", "배정", "사용", "잔여(반납)"],
             "rows": [[r["name"], f"{r['share']}%", f"{r['alloc']:,}", f"{r['spent']:,}", f"{r['left']:,}"] for r in info["budget"]]}
    table2 = purchase_table(pu)
    lab = info["labor"]
    fields.append(["인건비 정산", f"투입 M/M 기준 {lab['plan']:,}원(정산일 {info['settle_date']}) · 인건비 배정 {lab['alloc']:,}원 · 사용 {lab['spent']:,}원"
                   + (" · 배정 초과" if lab["over"] else "")])
    table3 = {"title": f"인건비 정산(기준 월 투입금 × 투입율 × 투입 개월, 착수일~{info['settle_date']})", "head": ["이름", "역할", "등급", "기준 월 투입금", "투입율", "기간", "M/M", "인건비"],
              "rows": [[r["name"], r["role"], r["grade"], f"{r['monthly']:,}원", f"{round(r['rate'] * 100)}%", f"{r['from']}~{r['to']}", B.mm_text(r['mm']), f"{r['cost']:,}원"] for r in info["roster"]]
              + [["합계", "", "", "", "", "", B.mm_text(info['mm']), f"{lab['plan']:,}원"]]}
    return _submit(ctx, user, "close", f"[완료 보고] {p['name']}", {"pid": pid, "force": force, "deliv": [True] * len(C.DELIVERABLES), "settle_date": info["settle_date"]}, fields, table, pid, table2, table3, chosen)


def purchase_table(pu) -> dict | None:
    rows = [[r["item"], f"{r['qty']:,} / {r['actual_qty']:,}", f"{r['plan_amt']:,}", f"{r['actual']:,}", f"{r['diff']:,}", r["status"]] for r in pu["rows"]]
    rows += [[f"(계획 외) {x['item']}", f"- / {x['qty']:,}", "-", f"{x['amount']:,}", f"{-x['amount']:,}", x["status"]] for x in pu["extra"]]
    if not rows:
        return None
    rows.append(["합계", "", f"{pu['plan_total']:,}", f"{pu['actual_total'] + pu['extra_total']:,}", f"{pu['plan_total'] - pu['actual_total'] - pu['extra_total']:,}", ""])
    return {"title": "구매/매입품 결산(계획 대비 실제)", "head": ["품목", "수량(계획/실제)", "계획 금액", "실제 금액", "차이", "상태"], "rows": rows}


# ---------- 결재 처리 ----------
def _finish(ctx, d, actor):
    from app.services import close_service
    d = ctx.repo.update("approvals", d["id"], {"status": "승인", "done_at": P.now(ctx)})
    if d["kind"] == "reg":
        p = P.open_from_doc(ctx, d, actor)
        d = ctx.repo.update("approvals", d["id"], {"pid": p["id"]})
    else:
        close_service.commit(ctx, d, actor)
    return d


def decide(ctx, did, user, ok: bool, note: str = "") -> dict:
    with ctx.repo.atomic():
        d = ctx.repo.get("approvals", did)
        if not d:
            raise not_found("결재 문서를 찾을 수 없습니다.")
        if d["status"] != AF.LIVE:
            raise conflict(f"이미 {d['status']} 처리된 문서입니다.")
        if d["kind"] == "close" and P.get_project(ctx, d["pid"]).get("closed"):
            raise conflict("이미 완료된 프로젝트입니다.")
        try:
            line, status = AF.decide(d["line"], user["id"], ok, P.now(ctx), (note or "").strip()[:200], P.is_super(user))
        except PermissionError as e:
            raise forbidden(str(e), "not_your_turn")
        if not ok and not (note or "").strip():
            raise bad_request("반려 사유를 입력하세요.")
        d = ctx.repo.update("approvals", did, {"line": line, "status": status if status != "승인" else AF.LIVE})
        record(ctx, user, f"{AF.KIND_NAME[d['kind']]} {'승인' if ok else '반려'}", None, f"{d['no']} {d['title']}" + (f" · 사유: {note.strip()}" if not ok else ""))
        if status == "승인":
            d = _finish(ctx, d, user)
    return _view(ctx, d)


def recall(ctx, did, user) -> dict:
    d = ctx.repo.get("approvals", did)
    if not d:
        raise not_found("결재 문서를 찾을 수 없습니다.")
    if d["drafter"] != user["id"]:
        raise forbidden("기안자만 회수할 수 있습니다.")
    if d["status"] != AF.LIVE:
        raise conflict("결재 중인 문서만 회수할 수 있습니다.")
    d = ctx.repo.update("approvals", did, {"status": "회수", "done_at": P.now(ctx)})
    record(ctx, user, f"{AF.KIND_NAME[d['kind']]} 회수", None, f"{d['no']} {d['title']}")
    return _view(ctx, d)
