"""문서 → 마크다운 (서버 안에서만, AI OCR 없음 — v4.48 토큰 절감).
1차: MarkItDown(Microsoft, MIT) — PDF(글자 있는 것)·DOCX·PPTX·XLSX 를 표·제목 구조가 있는 마크다운으로.
2차(재시도): 1차 결과가 비었거나 깨졌으면 다른 추출기로 한 번 더 — PDF 는 pypdf, DOCX 는 본문 XML 직접 추출.
그래도 안 되면(스캔 PDF·사진·깨진 글꼴) 텍스트 없음으로 돌려준다. AI 에 원본을 보내 OCR 하지 않는다(토큰·외부 전송 없음).
품질 검사: 글자 수가 너무 적거나, 깨진 문자(�)·pdfminer 의 (cid:N) 표기가 많으면 실패로 본다.
구현 시점: v4.48
"""
import io
import re
import zipfile
from xml.etree import ElementTree

MIN_CHARS = 20               # PDF: 공백을 뺀 글자 수가 이보다 적으면 스캔(이미지) PDF 로 본다. 오피스 문서는 1자 이상이면 됨
BAD_RATIO = 0.05             # 깨진 문자 비율이 이보다 크면 '깨짐'
_CID = re.compile(r"\(cid:\d+\)")


def quality(md: str, min_chars: int = MIN_CHARS) -> str | None:
    """None = 쓸 만함. 아니면 실패 이유."""
    t = re.sub(r"\s+", "", md or "")
    if len(t) < max(1, min_chars):
        return "추출된 글자가 거의 없음"
    bad = t.count("�") + sum(len(m) for m in _CID.findall(t))
    if bad / len(t) > BAD_RATIO:
        return "글자가 깨짐(글꼴 정보 없음)"
    return None


_MID = None


def warm() -> None:
    """MarkItDown 첫 import 가 3초가량 걸려, 서버 시작 직후 뒤에서 미리 불러 둔다(첫 업로드 지연 방지)."""
    global _MID
    if _MID is None:
        from markitdown import MarkItDown
        _MID = MarkItDown(enable_plugins=False)


def _markitdown(data: bytes, ext: str) -> str:
    from markitdown import StreamInfo
    warm()
    r = _MID.convert_stream(io.BytesIO(data), stream_info=StreamInfo(extension=ext))
    return r.text_content or ""


def _pypdf(data: bytes) -> str:
    from pypdf import PdfReader
    pages = []
    for i, p in enumerate(PdfReader(io.BytesIO(data)).pages, 1):
        t = (p.extract_text() or "").strip()
        if t:
            pages.append(f"<!-- p.{i} -->\n{t}")
    return "\n\n".join(pages)


def docx_text(data: bytes) -> str:
    ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    root = ElementTree.fromstring(zipfile.ZipFile(io.BytesIO(data)).read("word/document.xml"))
    out = []
    for para in root.iter(ns + "p"):
        t = "".join(x.text or "" for x in para.iter(ns + "t")).strip()
        if t:
            out.append(t)
    return "\n\n".join(out)


RETRY = {".pdf": _pypdf, ".docx": docx_text}
CONVERTIBLE = (".pdf", ".docx", ".pptx", ".xlsx")


def to_markdown(ext: str, data: bytes) -> tuple[str, str, str | None]:
    """(마크다운, 사용한 방법, 실패 이유). 실패면 마크다운은 ''."""
    if ext not in CONVERTIBLE:
        return "", "", "이미지는 서버에서 글자를 뽑을 수 없습니다(AI OCR 사용 안 함)"
    why, broken = None, 0
    try:
        md = _markitdown(data, ext).strip()
        why = quality(md, MIN_CHARS if ext == ".pdf" else 1)
        if not why:
            return md, "markitdown", None
    except Exception:                            # 변환기 오류는 재시도로 넘긴다
        broken += 1
    retry = RETRY.get(ext)
    if retry:
        try:
            md = retry(data).strip()
            w2 = quality(md, MIN_CHARS if ext == ".pdf" else 1)
            if not w2:
                return md, "retry", None
            why = w2
        except Exception:
            broken += 1
    if broken and not why:
        return "", "", "문서를 읽지 못했습니다(손상되었거나 암호가 걸린 파일일 수 있음)"
    if ext == ".pdf" and why == "추출된 글자가 거의 없음":
        why = "글자가 없는 스캔(이미지) PDF로 보입니다"
    return "", "", why or "추출된 글자가 없습니다"
