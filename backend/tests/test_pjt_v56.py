"""v5.6 PJT 등록·수행: 총비용과 실제 집행 비용 구분, M/M 둘째 자리, 원 단위 쉼표, myAI 프로젝트 상세 조회(문서번호·이름·코드).
기준 건(라이브 BR-2026-0401 과 같은 숫자): 수퍼관리자 한대표가 혼자 PM 25% · 1개월(기준 월 투입금을 8,000,000원으로 맞춤) → 인건비 2,000,000 · 기타비용 200,000 → 총액 2,500,000 · 제경비 300,000."""
from app.domain import budget as B
from app.services import chat_actions as CA
from app.services import chat_lookup as CL
from app.services import project_service as P

BODY = {"kind": "제안", "name": "테스트 등록", "client": "한국화약", "months": 1, "start": "2026-12-31", "auto": True,
        "stage": {"type": "qual", "names": ["착수", "제안 초안", "제안 완성"]}, "out_cost": 0, "etc_cost": 200_000,
        "people": [{"uid": "u_owner", "role": "PM", "rate": 0.25}], "purchases": []}


def _open(client, auth):
    owner = auth("u_owner")
    lab = client.get("/admin/settings", headers=owner).json()["labor"]
    lab["grades"][0]["monthly"] = 8_000_000                                     # 임원급 → 8,000,000원(라이브 차·부장과 같은 금액)
    assert client.put("/admin/labor", json=lab, headers=owner).status_code == 200
    d = client.post("/approvals/reg", json=BODY, headers=owner).json()
    assert d.get("id"), d
    doc = client.post(f"/approvals/{d['id']}/decide", json={"ok": True}, headers=owner).json() if d["status"] == "결재 중" else d
    return d, doc["pid"]


def test_compose_and_cost_split_keep_formula():
    made = B.compose(2_000_000, 0, 0, 200_000)
    assert made["total"] == 2_500_000 and made["amounts"]["ovh"] == 300_000          # 계산식(총액 = 직접비 / 0.88)은 그대로
    rows = B.rows(B.from_amounts(made["amounts"]), [])
    cs = B.cost_split(rows)
    assert (cs["total"], cs["labor"], cs["cash"]) == (2_500_000, 2_000_000, 500_000)   # 실제 집행 = 총비용 − 내부 인건비, 제경비 포함
    led = [{"k": "etc", "kind": "spend", "amount": 50_000}, {"k": "labor", "kind": "spend", "amount": 2_000_000}]
    cs = B.cost_split(B.rows(B.from_amounts(made["amounts"]), led))
    assert cs["spent"] == 2_050_000 and cs["cash_spent"] == 50_000                       # 인건비 정산분은 실제 집행에서 뺀다
    assert B.mm_text(0.25) == "0.25" and B.mm_text(1) == "1.00" and B.mm_text(0.125) == "0.13"
    assert P.won(2_500_000) == "2,500,000원" and P.won(8_000_000) == "8,000,000원"     # 만원 줄임 없음


def test_reg_doc_shows_cash_cost_and_mm(client, auth):
    d, pid = _open(client, auth)
    f = dict(d["fields"])
    assert f["결의 금액"] == "2,500,000원"
    assert f["실제 집행 비용"].startswith("500,000원") and "제경비 포함" in f["실제 집행 비용"]
    keys = [x[0] for x in d["fields"]]
    assert keys.index("실제 집행 비용") == keys.index("결의 금액") + 1
    row = d["table3"]["rows"][0]
    assert row[0] == "한대표" and row[3:] == ["8,000,000원", "25%", "0.25", "2,000,000원"]   # 0.2 로 반올림하지 않음
    p = client.get(f"/projects/{pid}", headers=auth("u_owner")).json()
    assert p["cost"] == {"total": 2_500_000, "labor": 2_000_000, "cash": 500_000, "spent": 0, "labor_spent": 0, "cash_spent": 0}
    assert p["roster"][0]["mm"] == 0.25 and p["mm"] == 0.25                              # 개인과 합계가 같은 자리
    assert any("총 예산 2,500,000원" in m["text"] for m in p["msgs"])                    # 방 개설 안내도 원 단위


def test_close_checklist_has_cost_split(client, auth):
    _, pid = _open(client, auth)
    info = client.get(f"/projects/{pid}/close-check", headers=auth("u_owner"))
    c = info.json()["cost"]
    assert c["total"] == 2_500_000 and c["labor"] == 2_000_000 and c["cash"] == 500_000


def test_myai_lookup_by_doc_no_name_and_code(client, auth, ctx):
    d, pid = _open(client, auth)
    user = ctx.repo.get("users", "u_owner")
    today = ctx.clock.today()
    code = ctx.repo.get("projects", pid)["code"]
    for q in (d["no"], f"{d['no']} 프로젝트 현황", "[제안] 테스트 등록", "테스트 등록 프로젝트", code):
        r = CL.pjt(ctx, user, {"q": q}, today)
        assert r["count"] == 1 and r["projects"][0]["code"] == code, q
    r = CL.pjt(ctx, user, {"q": d["no"]}, today)
    x = r["projects"][0]
    assert d["no"] in r["note"]
    assert [ph["name"] for ph in x["phases"]] == ["착수", "제안 초안", "제안 완성"]
    assert x["people"][0] == {"name": "한대표", "role": "PM", "rate": "25%", "mm": "0.25", "monthly": "8,000,000원",
                              "labor_cost": "2,000,000원", "period": "2026-12-31 ~ 2027-01-30"}
    assert x["orders"]["count"] == 0
    assert [(z["no"], z["kind"], z["status"]) for z in x["docs"]] == [(d["no"], "예산 결의", "승인")]
    items = {b["name"]: b for b in x["budget_items"]}
    assert items["인건비"]["alloc"] == "2,000,000원" and items["기타비용"]["alloc"] == "200,000원" and items["제경비"]["alloc"] == "300,000원"
    assert x["cost"]["total_cost"] == "2,500,000원" and x["cost"]["cash_cost"] == "500,000원" and x["cost"]["internal_labor"] == "2,000,000원"
    assert CL.pjt(ctx, user, {"q": "BR-2026-9999"}, today)["count"] == 0
    other = ctx.repo.get("users", "u_jh")                                                 # 투입 인력이 아니면 문서번호로도 못 본다
    assert all(p["code"] != code for p in CL.pjt(ctx, other, {"q": d["no"]}, today)["projects"])


def test_pjt_status_question_is_not_screen_redirect(ctx):
    user = ctx.repo.get("users", "u_me")
    today = ctx.clock.today()
    r = CA.resolve(ctx, user, {"kind": "pjt_screen"}, today, "테스트 등록 프로젝트 발주 현황 보여줘")
    assert r.get("lookup") and r.get("pjt")
    assert "lookup_pjt" in CA.tool_result(r)["note"]
    r = CA.resolve(ctx, user, {"kind": "pjt_screen"}, today, "테스트 등록 프로젝트에 발주 올려줘")
    assert "채팅에서는 등록하지 않습니다" in r["none"]
