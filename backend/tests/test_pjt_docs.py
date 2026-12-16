"""PJT 증빙 문서: 업로드(제목 필수·형식·권한) → md 변환(서버 안: MarkItDown → 재시도, AI OCR 없음 v4.48) → 300자 요약, 외부 전송 선택, 한도·실패·재처리."""
import io
import zipfile
from urllib.parse import quote

import pytest

from app.agent.client import AIError

PID = "p_demo1"
SCAN_PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"      # 글자 없는(스캔·깨진) PDF


def pdf_bytes(lines):
    """글자가 들어 있는 1쪽 PDF(Helvetica)."""
    txt = "BT /F1 12 Tf 50 750 Td " + " ".join(f"({l}) Tj 0 -16 Td" for l in lines) + " ET"
    objs = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>",
            f"<</Length {len(txt)}>>stream\n{txt}\nendstream", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    x = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + "".join(f"{o:010d} 00000 n \n" for o in offs).encode()
    return out + f"trailer<</Size {len(objs) + 1}/Root 1 0 R>>\nstartxref\n{x}\n%%EOF".encode()


PDF = pdf_bytes(["QUOTATION R760 development server", "Total 13,000,000 KRW", "Delivery 2026-12-20"])
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class DocAI:
    def __init__(self, fail=False):
        self.calls, self.fail = [], fail

    def complete(self, system, messages, tools=None, max_tokens=600, tool_choice=None, timeout=None):
        content = messages[0]["content"]
        kinds = [b["type"] for b in content] if isinstance(content, list) else ["text"]
        self.calls.append({"kinds": kinds, "system": system, "max_tokens": max_tokens, "timeout": timeout})
        if self.fail:
            raise AIError("Claude 호출 실패(529) overloaded", 529)
        assert "document" not in kinds and "image" not in kinds, "AI OCR 금지(v4.48)"
        return {"text": "대한유통이 제출한 개발 서버 2대 견적서로 총액은 1,300만원이다. " * 12, "usage": {"input_tokens": 300, "output_tokens": 200}, "stop": "end_turn"}


@pytest.fixture(autouse=True)
def tmp_uploads(ctx, tmp_path):
    object.__setattr__(ctx.settings, "upload_dir", str(tmp_path))
    return tmp_path


def up(client, h, data, name, title="견적서", ai=True, th="main"):
    hd = {**h, "Content-Type": "application/octet-stream", "X-Filename": quote(name), "X-Title": quote(title), "X-Thread": th, "X-Ai": "1" if ai else "0"}
    return client.post(f"/projects/{PID}/files", content=data, headers=hd)


def docx_bytes(text):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("word/document.xml", f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:body></w:document>')
    return b.getvalue()


def files(client, h):
    return {f["id"]: f for f in client.get(f"/projects/{PID}", headers=h).json()["files"]}


def test_upload_validation_and_permissions(client, auth):
    me, owner, tl = auth("u_me"), auth("u_owner"), auth("u_tl")
    assert up(client, me, PDF, "a.pdf", title="  ").json()["error"]["code"] == "doc_title"
    assert up(client, me, b"MZ...", "a.exe").json()["error"]["code"] == "doc_ext"
    assert up(client, me, b"not a pdf", "a.pdf").status_code == 400                    # 확장자만 바꾼 파일
    assert up(client, owner, PDF, "a.pdf").status_code == 200                           # v4.67 수퍼관리자: 투입 인력이 아니어도 PM 권한
    assert client.post("/projects/p_demo0/files", content=PDF, headers={**me, "X-Filename": "a.pdf", "X-Title": quote("x")}).status_code == 409   # 완료 PJT
    r = up(client, tl, PDF, "a.pdf")
    assert r.status_code == 200


def test_pdf_local_markdown_then_summary(client, auth, ctx):
    """글자 있는 PDF: 서버 안에서 MarkItDown 으로 md → AI 는 요약 1회만(원본을 AI 로 보내지 않음)."""
    me = auth("u_me")
    ai = DocAI()
    ctx.ai = ai
    r = up(client, me, PDF, "견적서_R760.pdf", title="개발 서버 견적서")
    assert r.status_code == 200 and r.json()["status"] == "대기"
    fid = r.json()["id"]
    f = files(client, me)[fid]                                                          # 백그라운드 처리 후
    assert f["status"] == "완료" and f["md_chars"] > 0 and len(f["summary"]) <= 300 and f["summary"].endswith("…")
    assert [c["kinds"] for c in ai.calls] == [["text"]] and "300자" in ai.calls[0]["system"]
    md = client.get(f"/pjt-files/{fid}/md", headers=me).json()
    assert "QUOTATION R760" in md["md"] and "13,000,000" in md["md"] and md["title"] == "개발 서버 견적서"
    d = client.get(f"/projects/{PID}", headers=me).json()
    assert any(m.get("card") == {"type": "file", "id": fid} and m["who"] == "u_me" for m in d["msgs"])
    assert any("문서 처리 완료 · 개발 서버 견적서" in m["text"] for m in d["msgs"])
    use = client.app.state.ctx.repo.get("ai_usage", f"u_me_{ctx.clock.today()}")
    assert use["count"] == 1 and set(use["by"]) == {"doc_summary"}                     # OCR 호출 없음
    assert client.get(f"/pjt-files/{fid}/file", headers=me).content == PDF
    assert client.get(f"/pjt-files/{fid}/file", headers=auth("u_owner")).status_code == 200   # 열람 가능(소유자)
    assert any(a["what"] == "PJT 증빙 업로드" for a in ctx.repo.find("audit"))


def test_scan_pdf_and_image_are_text_none_without_ai(client, auth, ctx):
    """스캔 PDF·사진: 재시도 후에도 글자가 없으면 '텍스트 없음', AI OCR·요약 호출 없음(토큰 0)."""
    ctx.ai = ai = DocAI()
    me = auth("u_me")
    ids = {}
    for data, name in ((SCAN_PDF, "스캔.pdf"), (PNG, "영수증.png")):
        fid = ids[name] = up(client, me, data, name, title="스캔 " + name).json()["id"]
        f = files(client, me)[fid]
        assert f["status"] == "텍스트 없음" and "AI OCR" in f["note"] and f["summary"] == "" and not f.get("md_chars"), f
    assert ai.calls == []
    d = client.get(f"/projects/{PID}", headers=me).json()
    assert any(m["text"].startswith("텍스트 없음 · 스캔 스캔.pdf") for m in d["msgs"] if m["kind"] == "system")


def test_image_is_original_only_with_clear_note_v464(client, auth, ctx):
    """사진·이미지(v4.64): md 변환·요약 대상이 아님을 분명히 안내. AI 처리 표시 없음, 다시 처리 막음, 변환기 호출 없음."""
    from app.services import doc_convert
    called = []
    orig = doc_convert.to_markdown
    doc_convert.to_markdown = lambda *a: called.append(a) or orig(*a)
    try:
        ctx.ai = ai = DocAI()
        me = auth("u_me")
        fid = up(client, me, PNG, "맥미니.png", title="로컬 서버용 맥미니").json()["id"]
        f = files(client, me)[fid]
        assert f["status"] == "텍스트 없음" and f["ai"] is False and f["note"].startswith("사진·이미지 파일은 마크다운(md)으로 바꾸지 않습니다"), f
        assert called == [] and ai.calls == []                                                    # 변환기·AI 모두 안 부름
        d = client.get(f"/projects/{PID}", headers=me).json()
        assert any(m["text"].startswith("사진 저장 · 로컬 서버용 맥미니") for m in d["msgs"] if m["kind"] == "system")
        r = client.post(f"/pjt-files/{fid}/reprocess", headers=me)
        assert r.status_code == 400 and r.json()["error"]["code"] == "doc_image"
        assert client.get(f"/pjt-files/{fid}/file", headers=me).content == PNG                    # 원본은 그대로 열람
    finally:
        doc_convert.to_markdown = orig


def test_office_formats_pptx_xlsx(client, auth, ctx):
    from openpyxl import Workbook
    from pptx import Presentation
    me = auth("u_me")
    wb = Workbook(); ws = wb.active; ws.append(["항목", "금액"]); ws.append(["식대", 12500]); ws.append(["교통비 출장 서울-부산", 30000])
    b = io.BytesIO(); wb.save(b)
    fid = up(client, me, b.getvalue(), "경비.xlsx", title="경비 내역").json()["id"]
    md = client.get(f"/pjt-files/{fid}/md", headers=me).json()["md"]
    assert "| 식대 | 12500 |" in md                                                         # 표 구조 유지
    p = Presentation(); sl = p.slides.add_slide(p.slide_layouts[1]); sl.shapes.title.text = "분기 보고"; sl.placeholders[1].text = "매출 15% 증가, 신규 고객 12곳 확보"
    b = io.BytesIO(); p.save(b)
    fid = up(client, me, b.getvalue(), "보고.pptx", title="분기 보고").json()["id"]
    assert "# 분기 보고" in client.get(f"/pjt-files/{fid}/md", headers=me).json()["md"]
    assert up(client, me, b"PK\x03\x04garbage", "x.pptx").status_code == 400               # 확장자만 바꾼 파일


def test_markitdown_failure_retries_with_other_extractor(monkeypatch):
    """1차(MarkItDown) 결과가 비거나 오류면 2차 추출기(PDF: pypdf, DOCX: XML)로 재시도."""
    from app.services import doc_convert as c
    monkeypatch.setattr(c, "_markitdown", lambda data, ext: "")
    md, how, why = c.to_markdown(".pdf", PDF)
    assert how == "retry" and "QUOTATION" in md and why is None
    md, how, _ = c.to_markdown(".docx", docx_bytes("검수 확인서 본문 내용입니다 납품 완료 확인함"))
    assert how == "retry" and "검수 확인서" in md
    assert c.quality("(cid:12)(cid:34)" * 20) and c.quality("짧음") and c.quality("정상적인 문서 본문입니다. " * 3) is None


def test_opt_out_sends_nothing(client, auth, ctx):
    ctx.ai = ai = DocAI()
    me = auth("u_me")
    fid = up(client, me, PDF, "계약서.pdf", title="계약서 원본", ai=False).json()["id"]
    f = files(client, me)[fid]
    assert ai.calls == [] and f["status"] == "저장됨" and "외부 전송 없음" in f["note"] and f["md_chars"] > 0   # md 는 서버에서 만듦
    fid = up(client, me, docx_bytes("검수 확인서 본문"), "검수.docx", title="검수 확인서", ai=False).json()["id"]
    f = files(client, me)[fid]
    assert ai.calls == [] and f["status"] == "저장됨" and "외부 전송 없음" in f["note"]
    assert client.get(f"/pjt-files/{fid}/md", headers=me).json()["md"] == "검수 확인서 본문"            # 로컬 텍스트화는 됨


def test_text_and_docx_need_only_summary(client, auth, ctx):
    me = auth("u_me")
    fid = up(client, me, "회의록\n- 결정: 12월 배포".encode(), "회의록.md", title="주간 회의록").json()["id"]
    f = files(client, me)[fid]                                                          # 키 없음: md 만
    assert f["status"] == "저장됨" and "AI가 연결되지 않아" in f["note"] and f["md_chars"] > 0
    ctx.ai = ai = DocAI()
    fid = up(client, me, docx_bytes("인수인계서 내용 정리 문서입니다"), "인수인계.docx", title="인수인계서").json()["id"]
    assert files(client, me)[fid]["status"] == "완료" and [c["kinds"] for c in ai.calls] == [["text"]]     # 요약만


def test_failure_and_reprocess(client, auth, ctx):
    me, jh = auth("u_me"), auth("u_jh")
    ctx.ai = DocAI(fail=True)
    fid = up(client, jh, PDF, "a.pdf", title="실패 문서").json()["id"]
    f = files(client, jh)[fid]
    assert f["status"] == "실패" and "529" in f["note"] and f["summary"] == "" and f["md_chars"] > 0     # md 는 됐고 요약만 실패
    assert client.post(f"/pjt-files/{fid}/reprocess", headers=auth("u_tl")).status_code == 403   # 올린 사람·PM 만
    ctx.ai = DocAI()
    assert client.post(f"/pjt-files/{fid}/reprocess", headers=me).status_code == 200            # PM
    assert files(client, jh)[fid]["status"] == "완료"


def test_daily_limit_stores_only(client, auth, ctx):
    object.__setattr__(ctx.settings, "ai_daily_in_tokens", 0)
    ctx.ai = DocAI()
    me = auth("u_me")
    fid = up(client, me, PDF, "a.pdf", title="한도 문서").json()["id"]
    f = files(client, me)[fid]
    assert f["status"] == "저장됨" and "한도" in f["note"] and f["md_chars"] > 0                  # md 는 서버에서, 요약은 한도 초과


def test_summary_input_is_capped(client, auth, ctx):
    """요약에 보내는 본문은 앞부분 3만 자까지(토큰 절감)."""
    ctx.ai = ai = DocAI()
    me = auth("u_me")
    fid = up(client, me, ("가나다라 " * 20000).encode(), "긴글.txt", title="긴 문서").json()["id"]
    f = files(client, me)[fid]
    sent = ai.calls[0]
    assert f["status"] == "완료" and "앞부분 30,000자" in f["note"]


def test_ocr_server(client, auth, ctx, monkeypatch):
    """사내 OCR 서버(OCR_URL, AI 아님)가 있으면 서버에서 못 뽑은 스캔 문서만 그쪽으로. 실패 → 텍스트 없음."""
    import httpx
    me = auth("u_me")
    ctx.ai = ai = DocAI()
    object.__setattr__(ctx.settings, "ocr_url", "http://ocr.local/convert")

    def down(*a, **k):
        raise httpx.ConnectError("refused")
    monkeypatch.setattr(httpx, "post", down)
    fid = up(client, me, SCAN_PDF, "a.pdf", title="OCR 서버 꺼짐").json()["id"]
    f = files(client, me)[fid]
    assert f["status"] == "텍스트 없음" and "OCR 서버에 연결하지 못했습니다" in f["note"] and ai.calls == []

    sent = {}

    def ok(url, content=None, timeout=None, headers=None):
        sent.update(url=url, size=len(content), type=headers["Content-Type"])
        return httpx.Response(200, json={"markdown": "QUOTATION Q-1 / Total 13,000,000 KRW"})
    monkeypatch.setattr(httpx, "post", ok)
    assert client.post(f"/pjt-files/{fid}/reprocess", headers=me).status_code == 200              # 연결 복구 후 다시 처리
    f = files(client, me)[fid]
    assert f["status"] == "완료" and sent == {"url": "http://ocr.local/convert", "size": len(SCAN_PDF), "type": "application/pdf"}
    assert [c["kinds"] for c in ai.calls] == [["text"]]
    sent.clear()
    up(client, me, PDF, "b.pdf", title="글자 있는 PDF")
    assert sent == {}                                                                              # 서버에서 뽑히면 OCR 서버도 안 씀
    fid = up(client, me, PNG, "c.png", title="사진").json()["id"]
    f = files(client, me)[fid]
    assert sent == {} and f["status"] == "텍스트 없음" and f["note"].startswith("사진·이미지 파일은")    # v4.65: 사진은 OCR 서버에도 보내지 않음


# ---------- my AI ----------
def myup(client, h, data, name, title="개인 문서", ai=True):
    hd = {**h, "Content-Type": "application/octet-stream", "X-Filename": quote(name), "X-Title": quote(title), "X-Ai": "1" if ai else "0"}
    return client.post("/bot/files", content=data, headers=hd)


def test_my_ai_file_same_pipeline_and_private(client, auth, ctx):
    me, jh, owner = auth("u_me"), auth("u_jh"), auth("u_owner")
    ctx.ai = ai = DocAI()
    r = myup(client, me, PDF, "견적.pdf", title="내 견적 메모")
    assert r.status_code == 200 and r.json()["id"].startswith("261127_seoyeon.kim_")
    fid = r.json()["id"]
    f = client.get(f"/bot/files/{fid}", headers=me).json()
    assert f["status"] == "완료" and len(f["summary"]) <= 300 and [c["kinds"] for c in ai.calls] == [["text"]]
    assert "QUOTATION" in client.get(f"/bot/files/{fid}/md", headers=me).json()["md"]
    assert client.get(f"/bot/files/{fid}/file", headers=me).content == PDF
    for other in (jh, owner):                                                              # 개인 문서: 본인만(소유자도 못 봄)
        assert client.get(f"/bot/files/{fid}", headers=other).status_code == 404
        assert client.get(f"/pjt-files/{fid}/md", headers=other).status_code == 404
    assert myup(client, me, PDF, "a.pdf", title="").status_code == 400
    fid2 = myup(client, me, PNG, "b.png", title="사진").json()["id"]
    f2 = client.get(f"/bot/files/{fid2}", headers=me).json()
    assert f2["status"] == "텍스트 없음" and f2["summary"] == "" and f2["ai"] is False and "마크다운(md)으로 바꾸지 않습니다" in f2["note"]
    assert not any((m.get("card") or {}).get("type") == "file" and (m.get("card") or {}).get("id") in (fid, fid2) for m in ctx.repo.find("pjt_msgs"))


def test_summarize_selected_text(client, auth, ctx):
    me = auth("u_me")
    assert client.post("/bot/summarize", json={"text": "짧은 글"}, headers=me).json()["error"]["code"] == "sum_short"
    long_text = "회의 결과 12월 15일까지 재고 모듈 이관을 끝내고 비용은 1,200만원 이내로 맞추기로 했다. " * 3
    r = client.post("/bot/summarize", json={"text": long_text}, headers=me)
    assert r.status_code == 503 and r.json()["error"]["code"] == "ai_off"                # 키 없음
    ctx.ai = ai = DocAI()
    r = client.post("/bot/summarize", json={"text": long_text}, headers=me).json()
    assert len(r["summary"]) <= 300 and r["chars"] == len(long_text.strip())
    assert ai.calls[-1]["kinds"] == ["text"] and "범위를 지정" in ai.calls[-1]["system"]
    assert client.post("/bot/summarize", json={"text": "가" * (ctx.settings.ai_paste_chars + 1)}, headers=me).json()["error"]["code"] == "sum_long"
    use = ctx.repo.get("ai_usage", f"u_me_{ctx.clock.today()}")
    assert use["by"]["text_summary"]["n"] == 1
    object.__setattr__(ctx.settings, "ai_daily_out_tokens", 0)
    assert client.post("/bot/summarize", json={"text": long_text}, headers=me).json()["error"]["code"] == "ai_limit"


def test_my_files_list_and_gone_original_v466(client, auth, ctx):
    """내 문서 목록(v4.66): 본인 것만 최신순, 원본이 저장소에 없으면 stored=False 와 '다시 올려 주세요' 안내(500 아님)."""
    from app.services import pjt_docs
    me, jh = auth("u_me"), auth("u_jh")
    a = myup(client, me, PDF, "a.pdf", title="첫 문서").json()["id"]
    ctx.clock.set("2026-11-27T10:00:00+09:00")
    b = myup(client, me, b"hello workhub doc", "b.txt", title="둘째 문서").json()["id"]
    myup(client, jh, b"other person doc", "c.txt", title="남의 문서")
    rows = client.get("/bot/files", headers=me).json()["files"]
    assert [r["id"] for r in rows] == [b, a] and all(r["stored"] for r in rows)                 # 본인 것만, 최신순
    f = ctx.repo.get("my_files", a)
    for ext in (f["ext"], ".md"):                                                               # 서버 재시작으로 원본이 사라진 상황
        p = pjt_docs._fpath(ctx, f, ext)
        if p.exists():
            p.unlink()
    rows = {r["id"]: r for r in client.get("/bot/files", headers=me).json()["files"]}
    assert rows[a]["stored"] is False and rows[b]["stored"] is True
    for path in (f"/bot/files/{a}/file", f"/bot/files/{a}/md"):
        r = client.get(path, headers=me)
        assert r.status_code == 404 and r.json()["error"]["code"] == "doc_gone" and "다시 올려" in r.json()["error"]["message"], path


def test_storage_layout_uid_day_same_folder_v469(client, auth, ctx):
    """v4.69 저장 구조: [사용자id]/[yymmdd]/[원본이름__문서ID] 로 원본과 md 가 같은 폴더·같은 이름(PJT 증빙도 올린 사람 기준)."""
    from pathlib import Path
    from app.services import pjt_docs
    me = auth("u_me")
    ctx.clock.set("2026-12-10T09:00:00+09:00")
    fid = myup(client, me, PDF, "견적서 v2/최종?.pdf", title="견적").json()["id"]
    f = ctx.repo.get("my_files", fid)
    root = Path(ctx.settings.upload_dir)
    src, md = pjt_docs._fpath(ctx, f, ".pdf"), pjt_docs._fpath(ctx, f, ".md")
    assert src.parent == md.parent == root / "u_me" / "261210", src
    assert src.name == f"최종__{fid}.pdf" and md.name == f"최종__{fid}.md" and src.exists() and md.exists()
    pid = up(client, me, PDF, "검수확인서.pdf", title="검수").json()["id"]
    g = ctx.repo.get("pjt_files", pid)
    assert pjt_docs._fpath(ctx, g, ".pdf") == root / "u_me" / "261210" / f"검수확인서__{pid}.pdf"


# ---------- v4.71 실패 처리: 암호 파일 바로 실패 · 일시 오류 3번 시도 후 실패 · 멈춘 처리 정리 ----------
def locked_pdf():
    from pypdf import PdfWriter, PdfReader
    w = PdfWriter(clone_from=PdfReader(io.BytesIO(PDF)))
    w.encrypt(user_password="1234", owner_password="owner")
    b = io.BytesIO(); w.write(b)
    return b.getvalue()


def test_locked_files_fail_at_once_without_retry_v471(client, auth, ctx):
    from app.services import pjt_docs
    ctx.ai = DocAI()
    me = auth("u_me")
    pid_ = up(client, me, locked_pdf(), "잠긴.pdf", title="잠긴 PDF").json()["id"]
    cfb = pjt_docs.CFB + b"\x00" * 600                                    # 암호 걸린 DOCX(OLE 형식)
    did = up(client, me, cfb, "잠긴.docx", title="잠긴 DOCX").json()["id"]
    fs = files(client, me)
    for fid in (pid_, did):
        f = fs[fid]
        assert f["status"] == "실패" and f["fail"] == "locked" and f["tries"] == 1 and "암호" in f["note"]
    assert ctx.ai.calls == []                                             # AI 로 보내지 않음
    r = client.post(f"/pjt-files/{pid_}/reprocess", headers=me)
    assert r.status_code == 400 and r.json()["error"]["code"] == "doc_locked"
    assert up(client, me, b"\x00" * 600, "x.docx").status_code == 400    # 그냥 깨진 파일은 여전히 거부


def test_owner_password_only_pdf_is_not_locked_v471():
    from pypdf import PdfWriter, PdfReader
    from app.services import pjt_docs
    w = PdfWriter(clone_from=PdfReader(io.BytesIO(PDF)))
    w.encrypt(user_password="", owner_password="owner")                  # 보기는 되고 편집만 막힌 PDF
    b = io.BytesIO(); w.write(b)
    assert not pjt_docs.locked(".pdf", b.getvalue()) and pjt_docs.locked(".pdf", locked_pdf())


def test_transient_error_retries_then_fails_v471(client, auth, ctx, monkeypatch):
    from app.services import pjt_docs
    monkeypatch.setattr(pjt_docs, "RETRY_WAIT", 0)
    ctx.ai = DocAI()
    n = {"c": 0}

    def boom(*a):
        n["c"] += 1
        raise RuntimeError("x")
    monkeypatch.setattr(pjt_docs, "_extract", boom)
    me = auth("u_me")
    fid = up(client, me, PDF, "a.pdf", title="계속 오류").json()["id"]
    f = files(client, me)[fid]
    assert n["c"] == pjt_docs.MAX_TRIES == 3
    assert f["status"] == "실패" and f["fail"] == "tries" and f["tries"] == 3 and "3번" in f["note"]

    real = pjt_docs.doc_convert.to_markdown
    n["c"] = 0

    def once(ctx_, f_, data):                                             # 첫 번째만 오류, 두 번째 성공
        n["c"] += 1
        if n["c"] == 1:
            raise RuntimeError("x")
        md, how, _ = real(f_["ext"], data)
        return md, False, how
    monkeypatch.setattr(pjt_docs, "_extract", once)
    fid = up(client, me, PDF, "b.pdf", title="한 번 오류").json()["id"]
    f = files(client, me)[fid]
    assert f["status"] == "완료" and f["tries"] == 2


def test_stuck_processing_is_retried_or_failed_v471(client, auth, ctx, monkeypatch):
    from datetime import timedelta
    from app.services import pjt_docs
    started = []
    monkeypatch.setattr(pjt_docs, "_safe_process", lambda c, fid: started.append(fid))
    ctx.ai = DocAI()
    me = auth("u_me")
    a = up(client, me, PDF, "a.pdf", title="멈춤1").json()["id"]
    b = up(client, me, PDF, "b.pdf", title="멈춤2").json()["id"]
    old = (ctx.clock.now() - timedelta(minutes=pjt_docs.STALE_MIN + 1)).isoformat()
    ctx.repo.update("pjt_files", a, {"status": "처리 중", "tries": 1, "started": old})        # 서버가 처리 도중 끊김
    ctx.repo.update("pjt_files", b, {"status": "처리 중", "tries": 3, "started": old})
    fs = files(client, me)
    assert fs[a]["status"] == "대기" and started == [a]                   # 다시 시도
    assert fs[b]["status"] == "실패" and fs[b]["fail"] == "tries"         # 횟수 다 씀
    ctx.repo.update("pjt_files", a, {"status": "처리 중", "started": ctx.clock.now().isoformat()})
    files(client, me)
    assert started == [a]                                                 # 최근 시작한 건 건드리지 않음


def test_my_file_permanent_delete_v472(client, auth, ctx):
    from app.services import pjt_docs
    ctx.ai = DocAI()
    me, other = auth("u_me"), auth("u_tl")
    fid = client.post("/bot/files", content=PDF, headers={**me, "X-Filename": quote("지울.pdf"), "X-Title": quote("지울 문서"), "X-Ai": "1",
                                                          "Content-Type": "application/octet-stream"}).json()["id"]
    f = ctx.repo.get("my_files", fid)
    p_orig = pjt_docs._fpath(ctx, f, ".pdf")
    p_md = pjt_docs._fpath(ctx, f, ".md")
    assert p_orig.exists() and p_md.exists()
    assert client.delete(f"/bot/files/{fid}", headers=other).status_code == 404      # 남의 문서는 존재도 숨김
    assert client.delete(f"/bot/files/{fid}", headers=me).status_code == 200
    assert not p_orig.exists() and not p_md.exists() and ctx.repo.get("my_files", fid) is None
    assert client.get(f"/bot/files/{fid}", headers=me).status_code == 404
    assert client.delete(f"/bot/files/{fid}", headers=me).status_code == 404
    assert any(a.get("what") == "내 문서 삭제" for a in ctx.repo.find("audit", {}))
