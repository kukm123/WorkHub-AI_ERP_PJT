"""PJT등록·완료: 예산 결의 → 팀장 검토 → 재무 결재 → PJT 자동 개설, 반려·회수, 완료 보고 → 정산·인력 해제·읽기 전용."""
REG = {"kind": "구축", "name": "물류 대시보드 구축", "client": "대한물류", "budget": 200, "months": 6, "tpl": "SI",
       "split": {"labor": 55, "out": 20, "mat": 17, "ovh": 8}, "people": [{"uid": "u_jh", "role": "PL"}, {"uid": "u_tl", "role": "백엔드 개발"}, {"uid": "u_fm", "role": "구매 담당"}],
       "purchases": [{"item": "GPU 서버", "qty": 1, "price": 20_000_000, "cat": "mat"}, {"item": "BI 라이선스", "qty": 2, "price": 3_000_000, "cat": "ovh"}]}


def test_line_preview(client, auth):
    line = client.get("/approvals/line", headers=auth("u_me")).json()       # 추천: 결재 = 팀장, 통보 = 재무
    assert [x["name"] for x in line["approvers"]] == ["이한솔"] and [x["name"] for x in line["notify"]] == ["오지원"]
    orgs = client.get("/projects/orgs", headers=auth("u_me")).json()
    assert orgs[0]["name"] == "개발본부" and any(o["path"] == "개발본부 › 개발1팀 › 백엔드파트" for o in orgs)
    ppl = {p["name"]: p for p in client.get("/projects/people", headers=auth("u_me")).json()}
    assert ppl["김서연"]["org_id"] == "o4"


def test_reg_validation(client, auth):
    me = auth("u_me")
    bad = {**REG, "split": {"labor": 55, "out": 20, "mat": 7, "ovh": 8}}
    r = client.post("/approvals/reg", json=bad, headers=me)
    assert r.status_code == 422 and "합계가 90%" in r.json()["error"]["message"]
    r = client.post("/approvals/reg", json={**REG, "people": [{"uid": "u_me", "role": "PL"}]}, headers=me)
    assert r.status_code == 422
    r = client.post("/approvals/reg", json={**REG, "people": [{"uid": "u_jh", "role": "PM"}]}, headers=me)
    assert r.status_code == 422 and "PM은 한 명" in r.json()["error"]["message"]              # 기안자(PM) + 박지훈(PM)
    r = client.post("/approvals/reg", json={**REG, "people": [{"uid": "u_jh", "role": " "}]}, headers=me)
    assert r.status_code == 422 and "역할을 입력" in r.json()["error"]["message"]
    r = client.post("/approvals/reg", json={**REG, "people": [{"uid": "u_jh", "role": "가" * 21}]}, headers=me)
    assert r.status_code == 422
    r = client.post("/approvals/reg", json={**REG, "purchases": [{"item": "장비", "qty": 1, "price": 40_000_000, "cat": "mat"}]}, headers=me)
    assert r.status_code == 422 and "구매 계획 합계" in r.json()["error"]["message"]          # 재료/장비비 배정 34,000,000 초과
    ok = client.post("/approvals/reg", json={**REG, "people": [{"uid": "u_me", "role": "백엔드 리드"}, {"uid": "u_jh", "role": "PM"}]}, headers=me)
    assert ok.status_code == 200                                                                # 다른 사람을 PM 으로, 기안자는 직접 기재 역할


def test_reg_approval_opens_project(client, auth, ctx):
    me, tl, fm = auth("u_me"), auth("u_tl"), auth("u_fm")
    d = client.post("/approvals/reg", json=REG, headers=me).json()
    assert d["status"] == "결재 중" and d["no"].startswith("BR-2026-") and d["kind"] == "reg"
    assert client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm).status_code == 403   # 아직 재무 차례 아님
    assert [x["id"] for x in client.get("/approvals", headers=tl).json()["todo"]] == [d["id"]]
    r = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=tl)
    assert r.status_code == 200 and r.json()["status"] == "결재 중"
    r = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm)
    doc = r.json()
    assert doc["status"] == "승인" and doc["pid"]
    p = client.get(f"/projects/{doc['pid']}", headers=me).json()
    assert p["project"]["code"] == "PJT-2026-023" and p["my_role"] == "PM"
    assert p["total"]["alloc"] == 200_000_000 and p["total"]["spent"] == 0
    assert [b["alloc"] for b in p["budget"]] == [110_000_000, 40_000_000, 34_000_000, 16_000_000]
    assert [(r["uid"], r["role"], r["rate"]) for r in p["project"]["roster"]] == [("u_me", "PM", .5), ("u_jh", "PL", 1.0), ("u_tl", "백엔드 개발", 1.0), ("u_fm", "구매 담당", .2)]
    assert [b["share"] for b in p["budget"]] == [55, 20, 17, 8]
    assert [(x["item"], x["status"]) for x in p["purchases"]["rows"]] == [("GPU 서버", "미발주"), ("BI 라이선스", "미발주")]
    assert d["table2"]["rows"][0][0] == "GPU 서버" and d["table"]["rows"][2][3] == "20,000,000원"
    assert p["project"]["period"] == {"start": "2026-11-27", "end": "2027-05-26"}
    assert [x["status"] for x in p["project"]["phases"]] == ["진행", "예정", "예정", "예정", "예정"]
    assert "예산 결의" in p["msgs"][0]["text"]
    assert doc["pid"] in {x["id"] for x in client.get("/projects", headers=tl).json()}
    whats = [a["what"] for a in ctx.repo.find("audit")]
    assert {"예산 결의서 상신", "예산 결의서 승인", "PJT 개설"} <= set(whats)
    assert client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm).status_code == 409


def test_auto_budget_ignores_client_split(client, auth):
    """인건비 5,400만 + 매입 1,000만 + 외주 600만 + 기타 200만 → 총액 81,818,182 · 제경비 9,818,182. 보낸 비율은 버린다."""
    me, tl, fm = auth("u_me"), auth("u_tl"), auth("u_fm")
    body = {"kind": "구축", "name": "자동 산정 대시보드", "client": "대한물류", "months": 6, "tpl": "SI", "auto": True,
            "budget": 1, "split": {"labor": 99, "out": 1, "mat": 0, "ovh": 0},
            "out_cost": 6_000_000, "etc_cost": 2_000_000,
            "people": [{"uid": "u_me", "role": "PM", "rate": 0.5}, {"uid": "u_jh", "role": "PL", "rate": 1}],
            "purchases": [{"item": "센서", "qty": 2, "price": 5_000_000, "cat": "ovh"}]}
    d = client.post("/approvals/reg", json=body, headers=me).json()
    assert d["payload"]["amounts"] == {"labor": 54_000_000, "mat": 10_000_000, "out": 6_000_000, "etc": 2_000_000, "ovh": 9_818_182}
    assert d["fields"][3] == ["결의 금액", "81,818,182원"]
    assert d["payload"]["purchases"][0]["cat"] == "mat"
    assert "99" not in d["table"]["rows"][0][1]
    client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=tl)
    doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm).json()
    p = client.get(f"/projects/{doc['pid']}", headers=me).json()
    assert p["total"]["alloc"] == 81_818_182
    assert [(b["k"], b["alloc"]) for b in p["budget"]] == [
        ("labor", 54_000_000), ("out", 6_000_000), ("mat", 10_000_000), ("etc", 2_000_000), ("ovh", 9_818_182)]
    bad = client.post("/approvals/reg", json={**body, "name": "음수 외주", "out_cost": -1}, headers=me)
    assert bad.status_code == 422 and "외주비" in bad.json()["error"]["message"]


def test_reject_needs_reason_and_recall(client, auth):
    me, tl = auth("u_me"), auth("u_tl")
    d = client.post("/approvals/reg", json=REG, headers=me).json()
    assert client.post(f"/approvals/{d['id']}/decide", json={"ok": False}, headers=tl).status_code == 400
    r = client.post(f"/approvals/{d['id']}/decide", json={"ok": False, "note": "예산 근거 보완"}, headers=tl)
    assert r.json()["status"] == "반려" and r.json()["line"][1]["note"] == "예산 근거 보완"
    d2 = client.post("/approvals/reg", json=REG, headers=me).json()
    assert client.post(f"/approvals/{d2['id']}/recall", headers=tl).status_code == 403
    assert client.post(f"/approvals/{d2['id']}/recall", headers=me).json()["status"] == "회수"
    mine = client.get("/approvals", headers=me).json()["mine"]
    assert {x["status"] for x in mine} >= {"반려", "회수"}
    assert client.get(f"/approvals/{d['id']}", headers=auth("u_jh")).status_code == 403          # 결재선 밖


def test_close_flow(client, auth, ctx):
    me, jh, tl, fm = auth("u_me"), auth("u_jh"), auth("u_tl"), auth("u_fm")
    chk = client.get("/projects/p_demo1/close-check", headers=me).json()
    assert not chk["all_ok"] and chk["is_pm"] and chk["total"]["left"] == 183_000_000
    assert client.post("/projects/p_demo1/close", json={"deliv": [True, True], "force": ""}, headers=jh).status_code == 403   # PM 만
    r = client.post("/projects/p_demo1/close", json={"deliv": [True, True], "force": ""}, headers=me)
    assert r.status_code == 422 and "강제 완료 사유" in r.json()["error"]["message"]
    r = client.post("/projects/p_demo1/close", json={"deliv": [True, False], "force": "고객 요청으로 조기 종료"}, headers=me)
    assert r.status_code == 422
    d = client.post("/projects/p_demo1/close", json={"deliv": [True, True], "force": "고객 요청으로 조기 종료"}, headers=me).json()
    assert d["kind"] == "close" and d["no"].startswith("CR-") and d["payload"]["force"]
    assert client.post("/projects/p_demo1/close", json={"deliv": [True, True], "force": "고객 요청으로 조기 종료"}, headers=me).status_code == 409
    client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=tl)
    doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm).json()
    assert doc["status"] == "승인"
    p = client.get("/projects/p_demo1", headers=me).json()
    assert p["readonly"] and p["project"]["closed"]
    assert p["project"]["settle"]["returned"] == 183_000_000 and p["project"]["settle"]["force"] == "고객 요청으로 조기 종료"
    assert p["project"]["settle"]["purchases"]["plan"] == 34_000_000 and p["project"]["settle"]["items"][0]["share"] == 54.2
    assert d["table2"]["title"].startswith("구매/매입품 결산") and d["table2"]["rows"][0][0] == "개발 서버 (R760)"
    assert all(x["status"] == "완료" for x in p["project"]["phases"])
    assert all(r["to"] == "2026-11-27" for r in p["project"]["roster"])
    ret = [e for e in ctx.repo.find("budget_ledger", where={"pid": "p_demo1"}) if e["kind"] == "return"]
    assert sum(e["amount"] for e in ret) == 183_000_000
    assert client.post("/projects/p_demo1/messages", json={"text": "x"}, headers=me).status_code == 409
    assert any(a["what"] == "PJT 완료·정산" for a in ctx.repo.find("audit"))


def test_labor_cost_by_rank_and_settings(client, auth, ctx):
    from app.services.project_service import months_between
    assert months_between("2026-11-27", "2027-05-26") == 6.0 and round(months_between("2026-01-01", "2026-01-31"), 3) == 1.0
    me, owner, fm = auth("u_me"), auth("u_owner"), auth("u_fm")
    ppl = {p["name"]: p for p in client.get("/projects/people", headers=me).json()}
    assert (ppl["한대표"]["grade"], ppl["한대표"]["monthly"]) == ("임원급", 10_000_000)
    assert (ppl["김서연"]["grade"], ppl["김서연"]["monthly"]) == ("차·부장", 8_000_000)          # 차장
    assert (ppl["박지훈"]["grade"], ppl["박지훈"]["monthly"]) == ("대리·과장", 5_000_000)        # 과장
    assert ppl["이한솔"]["monthly"] == 8_000_000                                                # 팀장 → 차·부장
    # 설정: 소유자만, 직급 중복 불가
    lab = client.get("/admin/settings", headers=owner).json()["labor"]
    assert [g["monthly"] for g in lab["grades"]] == [10_000_000, 8_000_000, 5_000_000, 3_500_000]
    lab["grades"][2]["monthly"] = 5_500_000
    assert client.put("/admin/labor", json=lab, headers=fm).status_code == 403
    assert client.put("/admin/labor", json=lab, headers=owner).status_code == 200
    bad = {**lab, "grades": [dict(g) for g in lab["grades"]]}
    bad["grades"][3]["ranks"] = bad["grades"][3]["ranks"] + ["과장"]
    assert client.put("/admin/labor", json=bad, headers=owner).status_code == 400
    assert any(a["what"] == "PJT 인건비 기준 수정" for a in ctx.repo.find("audit"))
    # 결의: 투입율 반영, 기준 금액은 상신 시점으로 고정
    body = {**REG, "people": [{"uid": "u_jh", "role": "PL", "rate": 0.5}, {"uid": "u_tl", "role": "백엔드 개발"}]}
    assert client.post("/approvals/reg", json={**body, "people": [{"uid": "u_jh", "role": "PL", "rate": 1.5}]}, headers=me).status_code == 422
    d = client.post("/approvals/reg", json=body, headers=me).json()
    rows = {r[0]: r for r in d["table3"]["rows"]}
    assert rows["김서연"][3:] == ["8,000,000원", "50%", "3.00", "24,000,000원"]        # PM 기본 50% × 6개월
    assert rows["박지훈"][3:] == ["5,500,000원", "50%", "3.00", "16,500,000원"]        # 바뀐 설정 반영
    assert rows["이한솔"][6] == "48,000,000원" and rows["합계"][6] == "88,500,000원"
    lab["grades"][2]["monthly"] = 9_000_000                                         # 상신 후 설정을 바꿔도
    client.put("/admin/labor", json=lab, headers=owner)
    client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=auth("u_tl"))
    doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm).json()
    p = client.get(f"/projects/{doc['pid']}", headers=me).json()
    r = {x["name"]: x for x in p["roster"]}
    assert r["박지훈"]["monthly"] == 5_500_000 and r["박지훈"]["rate"] == 0.5 and r["박지훈"]["cost"] == 16_500_000   # 결의 시점 값 유지
    assert p["labor"] == {"plan": 88_500_000, "alloc": 110_000_000, "spent": 0, "over": False}


def _open(client, auth, body):
    me = auth("u_me")
    d = client.post("/approvals/reg", json=body, headers=me)
    assert d.status_code == 200, d.text
    d = d.json()
    client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=auth("u_tl"))
    doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=auth("u_fm")).json()
    return d, client.get(f"/projects/{doc['pid']}", headers=me).json()


def test_stage_qualitative_custom_names(client, auth):
    me = auth("u_me")
    bad = [{"type": "qual", "names": ["하나"]}, {"type": "qual", "names": ["요구 분석", " "]}, {"type": "qual", "names": ["가" * 21, "나"]}, {"type": "x"}]
    for st in bad:
        assert client.post("/approvals/reg", json={**REG, "stage": st}, headers=me).status_code == 422
    names = ["요구 분석", "PoC", "파일럿", "전사 확산"]
    d, p = _open(client, auth, {**REG, "stage": {"type": "qual", "names": [" 요구 분석 ", "PoC", "파일럿", "전사 확산"]}})
    assert ["단계 구성", "정성형 4단계 · 요구 분석 → PoC → 파일럿 → 전사 확산"] in d["fields"]
    assert [x["name"] for x in p["project"]["phases"]] == names and p["project"]["phases"][0]["status"] == "진행"
    assert p["stage_type"] == "qual" and p["tpl_name"] == "정성형 4단계"
    pid = p["project"]["id"]
    g = client.post(f"/projects/{pid}/gate", json={}, headers=me).json()
    assert (g["from"], g["to"]) == ("요구 분석", "PoC")
    assert client.post(f"/projects/{pid}/progress", json={"value": 1}, headers=me).status_code == 422     # 정성형은 실적 입력 없음


def test_stage_quantitative_progress_and_close(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    assert client.post("/approvals/reg", json={**REG, "stage": {"type": "quant", "metric": "", "target": 0}}, headers=me).status_code == 422
    d, p = _open(client, auth, {**REG, "stage": {"type": "quant", "metric": "현장 설치 대수", "target": 120, "unit": "대"}})
    assert ["단계 구성", "정량형 · 현장 설치 대수 목표 120대"] in d["fields"]
    pid = p["project"]["id"]
    assert p["stage_type"] == "quant" and p["project"]["phases"] == [] and p["progress"] == 0
    r = client.post(f"/projects/{pid}/gate", json={}, headers=me)
    assert r.status_code == 422 and r.json()["error"]["code"] == "quant_project"
    assert client.post(f"/projects/{pid}/progress", json={"value": -1}, headers=jh).status_code == 400
    m = client.post(f"/projects/{pid}/progress", json={"value": 45, "note": "1차 설치"}, headers=jh).json()   # PL 입력
    assert m["value"] == 45 and m["log"][-1]["note"] == "1차 설치"
    p = client.get(f"/projects/{pid}", headers=me).json()
    assert p["progress"] == 37.5 and "실적 입력 · 현장 설치 대수 0대 → 45대 (목표 120대, 37.5%)" in p["msgs"][-1]["text"]
    assert {x["id"]: x for x in client.get("/projects", headers=me).json()}[pid]["phase"] == "현장 설치 대수 37.5%"
    chk = client.get(f"/projects/{pid}/close-check", headers=me).json()["checks"][0]
    assert chk["label"].startswith("정량 목표 달성") and not chk["ok"] and chk["detail"] == "45 / 120대"
    client.post(f"/projects/{pid}/progress", json={"value": 120}, headers=me)
    assert client.get(f"/projects/{pid}/close-check", headers=me).json()["checks"][0]["ok"]
    assert any(a["what"] == "PJT 실적 입력" for a in ctx.repo.find("audit"))
    fm = auth("u_fm")                                                            # 구매 담당: pjt 읽기 → 실적 입력 불가
    assert client.post(f"/projects/{pid}/progress", json={"value": 1}, headers=fm).status_code == 403



def test_custom_line_and_notify(client, auth, ctx):
    me, tl, fm, owner, jh = auth("u_me"), auth("u_tl"), auth("u_fm"), auth("u_owner"), auth("u_jh")
    bad = [{"approvers": [], "notify": []}, {"approvers": ["u_me"], "notify": []}, {"approvers": ["u_tl"], "notify": ["u_tl"]},
           {"approvers": ["u_new1"], "notify": []}, {"approvers": ["u_tl"] * 2, "notify": []}]
    for ln in bad:
        r = client.post("/approvals/reg", json={**REG, "line": ln}, headers=me)
        assert r.status_code == 422 and r.json()["error"]["code"] == "line_invalid", ln
    d = client.post("/approvals/reg", json={**REG, "line": {"approvers": ["u_tl", "u_owner"], "notify": ["u_fm"]}}, headers=me).json()
    assert [(x["name"], x["role"]) for x in d["line"]] == [("김서연", "기안"), ("이한솔", "결재 1"), ("한대표", "결재 2")]
    assert [x["name"] for x in d["notify"]] == ["오지원"]
    assert [x["id"] for x in client.get("/approvals", headers=fm).json()["notify"]] == [d["id"]]      # 통보함
    assert client.get(f"/approvals/{d['id']}", headers=fm).status_code == 200                        # 통보 대상은 열람 가능
    assert client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=fm).status_code == 403   # 결재는 못 함
    assert client.get(f"/approvals/{d['id']}", headers=jh).status_code == 403
    assert client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=jh).status_code == 403      # 결재선 밖·차례 아님
    doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=owner).json()       # v4.67 수퍼관리자 전결: 차례 무관, 남은 단계 일괄 승인
    assert doc["status"] == "승인" and doc["pid"]
    assert [(s["status"], s.get("note", "")) for s in doc["line"][1:]] == [("승인", "수퍼관리자 전결"), ("승인", "수퍼관리자 전결")]
    # 완료 보고도 결재선 지정
    pid = doc["pid"]
    r = client.post(f"/projects/{pid}/close", json={"deliv": [True, True], "force": "테스트 조기 종료", "line": {"approvers": ["u_owner"], "notify": ["u_fm", "u_tl"]}}, headers=me).json()
    assert [x["role"] for x in r["line"]] == ["기안", "결재"] and len(r["notify"]) == 2


def test_end_to_end_settlement_consistency(client, auth, ctx):
    """등록 → 수행 → 완료 전 구간: 인건비는 투입 M/M 로 정산, 완료 보고 결재 중엔 업무 잠금, 결재받은 숫자 = 확정 정산, 미처리 항목 취소."""
    me, tl, fm, jh = auth("u_me"), auth("u_tl"), auth("u_fm"), auth("u_jh")
    body = {"kind": "유지보수", "name": "정산 점검", "budget": 100, "months": 3, "start": "2026-12-01", "split": {"labor": 60, "out": 10, "mat": 20, "ovh": 10},
            "people": [{"uid": "u_jh", "role": "PL"}, {"uid": "u_fm", "role": "구매 담당"}], "purchases": [{"item": "서버", "qty": 1, "price": 5_000_000}],
            "stage": {"type": "qual", "names": ["착수", "수행", "종료"]}, "line": {"approvers": ["u_tl"], "notify": ["u_fm"]}}
    d = client.post("/approvals/reg", json=body, headers=me).json()
    pid = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=tl).json()["pid"]
    # 착수 전에 점검하면 인건비 0
    assert client.get(f"/projects/{pid}/close-check", headers=me).json()["labor"]["plan"] == 0
    ctx.clock.set("2027-01-31T10:00:00+09:00")                               # 2개월 수행
    o = client.post(f"/projects/{pid}/orders", json={"plan": "pp1"}, headers=fm).json()
    assert client.post(f"/orders/{o['id']}/approve", headers=me).status_code == 200
    pending = client.post(f"/projects/{pid}/orders", json={"item": "케이블", "qty": 1, "price": 100_000}, headers=fm).json()
    client.post(f"/projects/{pid}/messages", json={"text": "@에이전트 로그 점검 할일 등록해줘"}, headers=jh)
    g = client.post(f"/projects/{pid}/gate", json={}, headers=jh).json()
    chk = client.get(f"/projects/{pid}/close-check", headers=me).json()
    # 인건비: 김서연 800만×50% + 박지훈 500만×100% + 오지원 500만×20% = 월 1,000만 × 2개월
    assert chk["labor"]["plan"] == 20_000_000 and chk["labor"]["spent"] == 20_000_000
    assert chk["total"]["spent"] == 25_000_000 and chk["total"]["left"] == 75_000_000
    assert next(c for c in chk["checks"] if c["label"].startswith("승인 대기"))["detail"] == "2건"     # 제안 1 + 단계 전환 1
    doc = client.post(f"/projects/{pid}/close", json={"deliv": [True, True], "force": "정산 점검 조기 종료", "line": {"approvers": ["u_tl"], "notify": []}}, headers=me).json()
    assert ["예산 정산", "배정 100,000,000원 · 사용 25,000,000원 · 반납 75,000,000원"] in doc["fields"]
    # 결재 중: 업무 잠금, 대화는 가능
    r = client.post(f"/orders/{pending['id']}/approve", headers=me)
    assert r.status_code == 409 and r.json()["error"]["code"] == "closing"
    assert client.post(f"/projects/{pid}/tasks", json={"title": "x"}, headers=jh).status_code == 409
    assert client.post(f"/projects/{pid}/messages", json={"text": "결재 대기 중"}, headers=jh).status_code == 200
    assert client.get(f"/projects/{pid}", headers=me).json()["closing"] is True
    ctx.clock.set("2027-02-10T10:00:00+09:00")                               # 결재가 열흘 뒤에 나도
    client.post(f"/approvals/{doc['id']}/decide", json={"ok": True}, headers=tl)
    p = client.get(f"/projects/{pid}", headers=me).json()
    st = p["project"]["settle"]
    assert (st["spent"], st["returned"], st["settle_date"]) == (25_000_000, 75_000_000, "2027-01-31")   # 결재받은 숫자 그대로
    assert st["labor"]["spent"] == 20_000_000 and st["cancelled"] == {"orders": 1, "proposals": 1, "gates": 1}
    assert {o["item"]: o["status"] for o in p["orders"]} == {"서버": "승인완료", "케이블": "취소"}
    assert [x["status"] for x in p["proposals"]] == ["취소"] and [x["status"] for x in p["gates"]] == ["취소"]
    assert all(r["to"] == "2027-01-31" for r in p["project"]["roster"])
    led = ctx.repo.find("budget_ledger", where={"pid": pid})
    assert sum(e["amount"] for e in led if e["kind"] == "spend") == 25_000_000 and sum(e["amount"] for e in led if e["kind"] == "return") == 75_000_000
    assert any(e["reason"] == "인건비 정산(투입 M/M)" and e["amount"] == 20_000_000 for e in led)


def test_close_report_rejected_unlocks(client, auth):
    me, tl, jh = auth("u_me"), auth("u_tl"), auth("u_jh")
    body = {"deliv": [True, True], "force": "테스트 잠금 해제", "line": {"approvers": ["u_tl"], "notify": []}}
    d = client.post("/projects/p_demo1/close", json=body, headers=me).json()
    assert client.post("/projects/p_demo1/tasks", json={"title": "잠김"}, headers=jh).status_code == 409
    client.post(f"/approvals/{d['id']}/decide", json={"ok": False, "note": "정산 보완"}, headers=tl)
    assert client.post("/projects/p_demo1/tasks", json={"title": "반려 후 다시 가능"}, headers=jh).status_code == 200
    d2 = client.post("/projects/p_demo1/close", json=body, headers=me).json()
    client.post(f"/approvals/{d2['id']}/recall", headers=me)
    assert client.get("/projects/p_demo1", headers=me).json()["closing"] is False


def test_pjt_kinds_v456(client, auth, ctx):
    """PJT 구분: 관리자가 목록을 정하고, 결의는 목록 안의 구분만 받으며, 표시는 '[구분] 이름'."""
    me, owner, fm, tl = auth("u_me"), auth("u_owner"), auth("u_fm"), auth("u_tl")
    assert client.get("/projects/kinds", headers=me).json() == ["제안", "CRM", "구축", "유지보수", "생산"]
    assert client.get("/admin/settings", headers=owner).json()["pjt_kinds"][0] == "제안"
    # 관리자만, 빈 목록·중복·대괄호·긴 이름 거절
    assert client.put("/admin/pjt-kinds", json={"kinds": ["A"]}, headers=me).status_code == 403
    for bad in ([], [" "], ["구축", "구축"], ["[x]"], ["가" * 13]):
        assert client.put("/admin/pjt-kinds", json={"kinds": bad}, headers=owner).status_code == 400, bad
    r = client.put("/admin/pjt-kinds", json={"kinds": [" 컨설팅 ", "구축", "", "R&D"]}, headers=owner)
    assert r.status_code == 200 and r.json()["kinds"] == ["컨설팅", "구축", "R&D"]
    assert client.get("/projects/kinds", headers=me).json() == ["컨설팅", "구축", "R&D"]
    assert any(a["what"] == "PJT 구분 수정" for a in ctx.repo.find("audit"))
    # 결의: 구분 없음·목록 밖 → 422
    assert client.post("/approvals/reg", json={**REG, "kind": ""}, headers=me).status_code == 422
    assert client.post("/approvals/reg", json={**REG, "kind": "제안"}, headers=me).status_code == 422
    d = client.post("/approvals/reg", json={**REG, "kind": "R&D"}, headers=me).json()
    assert d["title"] == "[예산 결의] [R&D] 물류 대시보드 구축"
    assert dict(d["fields"])["사업명"] == "[R&D] 물류 대시보드 구축"
    for who in (tl, fm):
        doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=who).json()
    assert doc["status"] == "승인"
    p = next(x for x in client.get("/projects", headers=me).json() if x["id"] == doc["pid"])
    assert p["kind"] == "R&D" and p["name"] == "물류 대시보드 구축"
    assert client.get(f"/projects/{doc['pid']}", headers=me).json()["project"]["kind"] == "R&D"


def test_super_admin_can_do_everything_alone_v467(client, auth, ctx):
    """v4.67 수퍼관리자(소유자) 단독 점검: 결재자 없이 상신 → 즉시 확정, 남의 문서 전결·반려, 투입 안 된 PJT 의 단계 전환·발주 승인·완료 보고."""
    owner, me, tl = auth("u_owner"), auth("u_me"), auth("u_tl")
    # 1) 소유자 기안 + 결재자 0명(본인만 넣어도 빠짐) → 바로 승인·PJT 개설
    d = client.post("/approvals/reg", json={**REG, "line": {"approvers": ["u_owner"], "notify": []}}, headers=owner).json()
    assert d["status"] == "승인" and d["pid"] and [s["role"] for s in d["line"]] == ["기안"]
    # 투입 인력 없이(소유자 혼자 PM) 등록도 가능
    solo = client.post("/approvals/reg", json={**REG, "name": "혼자 등록 점검", "people": [], "line": {"approvers": [], "notify": []}}, headers=owner).json()
    assert solo.get("status") == "승인", solo
    assert [x["uid"] for x in client.get(f"/projects/{solo['pid']}", headers=owner).json()["roster"]] == ["u_owner"]
    r = client.post("/approvals/reg", json={**REG, "people": [], "line": {"approvers": ["u_tl"], "notify": []}}, headers=me)
    assert r.status_code == 422 and "투입 인력" in r.json()["error"]["message"]           # 일반 직원은 여전히 필요
    # 일반 직원은 여전히 결재자 1명 이상 필요
    r = client.post("/approvals/reg", json={**REG, "line": {"approvers": [], "notify": []}}, headers=me)
    assert r.status_code == 422 and r.json()["error"]["code"] == "line_invalid"
    # 2) 남의 문서: 결재함(todo)에 보이고 차례와 무관하게 반려 가능(사유 필수)
    d2 = client.post("/approvals/reg", json={**REG, "name": "전결 반려 점검", "line": {"approvers": ["u_tl"], "notify": []}}, headers=me).json()
    assert d2["id"] in [x["id"] for x in client.get("/approvals", headers=owner).json()["todo"]]
    assert client.post(f"/approvals/{d2['id']}/decide", json={"ok": False}, headers=owner).status_code == 400
    r = client.post(f"/approvals/{d2['id']}/decide", json={"ok": False, "note": "점검 반려"}, headers=owner).json()
    assert r["status"] == "반려" and r["line"][1]["status"] == "반려" and "수퍼관리자 전결" in r["line"][1]["note"]
    # 3) 소유자가 투입되지 않은 PJT(직원이 등록): 발주 승인·완료 보고 상신(결재자 0명 → 즉시 완료)
    d3 = client.post("/approvals/reg", json={**REG, "name": "단독 운영 점검", "line": {"approvers": ["u_tl"], "notify": []}}, headers=me).json()
    pid = client.post(f"/approvals/{d3['id']}/decide", json={"ok": True}, headers=owner).json()["pid"]
    p = client.get(f"/projects/{pid}", headers=owner).json()
    assert p["my_role"] == "PM" and not p["readonly"] and "u_owner" not in [x["uid"] for x in p["roster"]]
    c = client.post(f"/projects/{pid}/close", json={"deliv": [True, True], "force": "수퍼관리자 단독 점검", "line": {"approvers": [], "notify": []}}, headers=owner)
    assert c.status_code == 200 and c.json()["status"] == "승인", c.json()
    assert client.get(f"/projects/{pid}", headers=owner).json()["project"]["closed"]
