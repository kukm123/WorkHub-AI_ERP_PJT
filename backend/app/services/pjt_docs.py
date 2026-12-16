"""
PJT 증빙 문서: 대화방에 파일을 끌어다 놓아 올린다(제목 필수). 올린 뒤 서버가 순서대로 처리한다.
  1) 텍스트화(md, 서버 안에서만): txt·md 는 그대로, PDF·DOCX·PPTX·XLSX 는 MarkItDown → 안 되면 다른 추출기로 재시도(doc_convert).
     AI 에 원본을 보내 OCR 하지 않는다(v4.48 토큰 절감). 스캔 PDF 는 '텍스트 없음'(OCR_URL 에 사내 OCR 서버가 있으면 그쪽으로).
     사진·이미지는 OCR 대상에서 빼고 원본만 저장한다(v4.65, md 안 됨 안내).
  2) 요약: 만든 md 앞부분을 AI(작업 summary 에 배정된 연결)에 보내 300자 이내 한국어 요약
- 본문(md) 앞부분이 외부 AI 서비스로 전송될 수 있으므로 올릴 때·카드에 '외부 처리 안내'를 보여 주고, [AI 처리 안 함]이면 md 만 만든다(외부 전송 없음).
- 요약 토큰은 올린 사람의 하루 입력·출력 한도에서 센다. 연결이 없거나 한도를 넘으면 md 만.
- 컬렉션 pjt_files. 파일은 UPLOAD_DIR/pjt/<pid>/<id><확장자>, 변환 결과는 같은 곳 <id>.md.
구현 시점: Phase 5(증빙) · Phase 6(AI)
"""
import io
import os
import re
import threading
import time
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote
from xml.etree import ElementTree

from app.agent import hub, usage
from app.audit import record
from app.errors import AppError, bad_request, conflict, forbidden, not_found
from app.services import doc_convert
from app.services import upload_paths as UP
from app.services import project_service as P

MAX_BYTES = 20 * 1024 * 1024            # 올리는 파일 20MB 이하
TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
         ".txt": "text/plain", ".md": "text/markdown", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
         ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
         ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
IMAGE_TYPES = (".png", ".jpg", ".jpeg", ".webp")
# 사진·이미지는 md·요약 대상이 아니다: MarkItDown 은 이미지에서 글자를 읽지 않고(메타데이터만), AI OCR 도 쓰지 않으며(v4.48),
# 사내 OCR 서버(OCR_URL)로도 보내지 않는다(v4.65). 원본만 저장하고 화면에서 미리 안내한다.
IMAGE_NOTE = "사진·이미지 파일은 마크다운(md)으로 바꾸지 않습니다(원본만 저장 · AI OCR 사용 안 함). 글자가 필요한 문서는 PDF·DOCX 로 올려 주세요."
ZIP_PART = {".docx": "word/document.xml", ".pptx": "ppt/presentation.xml", ".xlsx": "xl/workbook.xml"}
SUMMARY_MAX = 300
MD_FOR_SUMMARY = 30_000                 # 요약 입력 상한(문자, v4.48: 40만 → 3만, 토큰 절감). 넘으면 앞부분만 쓰고 그 사실을 기록한다
NOTICE = P.DOC_NOTICE
# 실패 처리(v4.71): 처리는 최대 MAX_TRIES 번까지 시도하고, 그래도 안 되면 '실패'로 끝낸다(무한 '처리 중' 방지).
MAX_TRIES = 3
RETRY_WAIT = 2.0                        # 일시 오류 뒤 다시 시도하기 전 대기(초)
STALE_MIN = 10                          # '대기·처리 중' 이 이만큼(분) 넘게 멈춰 있으면 서버가 중간에 끊긴 것으로 보고 다시 시도/실패
CFB = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"   # 암호 걸린 DOCX·PPTX·XLSX 는 ZIP 이 아니라 이 형식(OLE)으로 저장된다
LOCKED_NOTE = "암호가 걸린 파일이라 열 수 없어 md 변환·요약을 하지 않았습니다. 원본은 저장되어 있습니다. 암호를 해제한 파일로 다시 올려 주세요."

SUM_SYSTEM = (f"너는 프로젝트 증빙 문서 요약기다. 마크다운 문서를 읽고 한국어 {SUMMARY_MAX}자 이내 한 문단으로 요약한다. "
              "문서 종류(견적서·계약서·회의록·검수확인서 등), 핵심 숫자(금액·수량·날짜), 당사자, 결론을 우선한다. "
              "머리말 없이 요약문만 출력한다.")


def _coll(ctx, fid: str) -> str:
    """개인 문서(my_files)와 PJT 증빙(pjt_files)을 가른다.
    예전 번호는 mf_ 또는 '_myfile_' 로 구분하고, 새 번호(YYMMDD_이메일아이디_####)는 어느 컬렉션에 있는지 본다."""
    s = str(fid)
    if s.startswith("mf_"):
        return "my_files"
    parts = s.rsplit("_", 3)
    if len(parts) == 4 and parts[1] == "myfile":
        return "my_files"
    if len(parts) == 4 and parts[1] == "pjtfile":
        return "pjt_files"
    if ctx.repo.get("my_files", fid):
        return "my_files"
    return "pjt_files"


def _fpath(ctx, f, ext) -> Path:
    """원본·md 경로. v4.69: [사용자id]/[yymmdd]/[원본이름__문서ID](.확장자|.md) — 원본과 md 가 같은 폴더·같은 이름."""
    d = f.get("dir") or f"pjt/{f['pid']}"
    return Path(ctx.settings.upload_dir) / d / f"{f.get('stem') or f['id']}{ext}"


def pub(f) -> dict:
    return {k: f.get(k) for k in ("id", "pid", "th", "title", "name", "ext", "size", "by", "t", "status", "ai", "summary", "note", "md_chars", "truncated", "ai_by",
                                  "tries", "fail")}


def _validate(name, title, data):
    name = os.path.basename(str(name or "").replace("\\", "/")).strip()[:120]
    ext = os.path.splitext(name)[1].lower()
    title = re.sub(r"\s+", " ", str(title or "")).strip()
    if not title or len(title) > 80:
        raise bad_request("문서 제목을 입력하세요(80자 이하).", "doc_title")
    if not name or ext not in TYPES:
        raise bad_request("올릴 수 있는 형식: PDF, DOCX, PPTX, XLSX, TXT, MD, 이미지(PNG·JPG·WEBP)", "doc_ext")
    if len(data) > MAX_BYTES:
        raise AppError(413, "doc_too_large", f"파일은 {MAX_BYTES // 1024 // 1024}MB 이하여야 합니다.")
    _check(ext, data)
    return name, ext, title


def _check(ext, data):
    if not data:
        raise bad_request("빈 파일입니다.")
    if ext == ".pdf" and not data.startswith(b"%PDF"):
        raise bad_request("PDF 파일이 아닙니다.")
    if ext == ".png" and not data.startswith(b"\x89PNG"):
        raise bad_request("PNG 파일이 아닙니다.")
    if ext in (".jpg", ".jpeg") and not data.startswith(b"\xff\xd8"):
        raise bad_request("JPG 파일이 아닙니다.")
    if ext == ".webp" and not (data[:4] == b"RIFF" and data[8:12] == b"WEBP"):
        raise bad_request("WEBP 파일이 아닙니다.")
    if ext in ZIP_PART and data.startswith(CFB):
        return                                              # 암호 걸린 오피스 문서: 원본은 받아 두고 처리 단계에서 '실패(암호)'로 안내
    if ext in ZIP_PART:
        try:
            ok = ZIP_PART[ext] in zipfile.ZipFile(io.BytesIO(data)).namelist()
        except zipfile.BadZipFile:
            ok = False
        if not ok:
            raise bad_request(f"{ext[1:].upper()} 파일이 아닙니다.")
    if ext in (".txt", ".md") and b"\x00" in data[:4096]:
        raise bad_request("텍스트 파일이 아닙니다.")


def upload(ctx, pid, user, name: str, title: str, data: bytes, th: str = "main", ai: bool = True) -> dict:
    """원본 저장 + 방에 문서 카드. AI 처리는 process() 를 뒤이어(백그라운드로) 부른다."""
    p = P.guard_write(ctx, pid, user)
    name, ext, title = _validate(name, title, data)
    ai = bool(ai) and ext not in IMAGE_TYPES                # 사진은 요약할 글자가 없어 AI 처리 대상이 아님
    th = P._thread(p, th)
    with ctx.repo.atomic():
        f = ctx.repo.add("pjt_files", {"pid": pid, "th": th, "title": title, "name": name, "ext": ext, "size": len(data), "by": user["id"],
                                       "t": P.now(ctx), "ai": bool(ai), "status": "대기", "summary": "", "note": "",
                                       "dir": UP.day_dir(ctx, user["id"])}, prefix="pf_")
        f = ctx.repo.update("pjt_files", f["id"], {"stem": UP.stem(name, f["id"])})
        path = _fpath(ctx, f, ext)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        P.post(ctx, pid, th, user["id"], "card", card={"type": "file", "id": f["id"]})
        record(ctx, user, "PJT 증빙 업로드", P.target(p), f"{title} · {name} · {len(data):,}B" + (" · AI 처리" if ai else " · AI 처리 안 함"))
    return pub(f)


def _update(ctx, fid, **kw):
    return ctx.repo.update(_coll(ctx, fid), fid, kw)


def _text(data: bytes) -> str:
    for enc in ("utf-8", "cp949"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    raise bad_request("텍스트 인코딩을 읽을 수 없습니다(UTF-8 또는 CP949).")


def _ai_call(ctx, uid, kind, system, content, max_tokens, skip_cls=None):
    """요약 등 → 작업 summary 에 배정된 연결로 호출(문서 OCR 은 AI 로 하지 않음, v4.48)."""
    ai = hub.client(ctx, "summary")
    if ai is None:
        raise (skip_cls or _Skip)("이 작업에 배정된 AI 연결이 없습니다(설정 > AI·MCP 연결 > AI 연결).")
    ok, _ = usage.reserve(ctx, uid)
    if not ok:
        raise (skip_cls or _Skip)("오늘 AI 토큰 한도를 넘었습니다(내일 [다시 처리]).")
    r = ai.complete(system, [{"role": "user", "content": content}], None, max_tokens, timeout=float(ctx.settings.ocr_timeout))
    u = r.get("usage") or {}
    usage.add_tokens(ctx, uid, kind, u.get("input_tokens", 0), u.get("output_tokens", 0))
    c = hub.used_conn(ai)
    return {**r, "by": hub.label(c) if c else None}


class _Skip(Exception):
    """요약 단계를 건너뜀(텍스트는 있음)."""


class _Locked(Exception):
    """암호가 걸린 문서. 몇 번을 다시 해도 결과가 같으므로 바로 실패 처리한다."""


class _Again(Exception):
    """일시 오류(저장소 읽기·알 수 없는 오류) — MAX_TRIES 까지 다시 시도한다."""


def locked(ext: str, data: bytes) -> bool:
    """암호 걸린 파일인지. PDF 는 빈 암호로 열리면(보기 전용 제한만 있는 PDF) 잠긴 것으로 보지 않는다."""
    if ext in ZIP_PART:
        return data.startswith(CFB)
    if ext == ".pdf":
        try:
            from pypdf import PdfReader
            r = PdfReader(io.BytesIO(data))
            return bool(r.is_encrypted) and not r.decrypt("")
        except Exception:
            return False
    return False


class _NoText(Exception):
    """서버에서 글자를 뽑지 못함(스캔 PDF·사진·깨진 글꼴). AI OCR 은 하지 않는다. 요약도 하지 않는다."""


def _ocr_server(ctx, f, data) -> tuple[str, bool]:
    """사내 OCR 서버(OCR_URL, AI 아님)가 있을 때만. 반환 (md, 일부만 변환됨)."""
    import httpx
    try:
        r = httpx.post(ctx.settings.ocr_url, content=data, timeout=float(ctx.settings.ocr_timeout),
                       headers={"Content-Type": TYPES[f["ext"]], "X-Filename": quote(f["name"])})
    except httpx.HTTPError:
        raise _NoText("사내 OCR 서버에 연결하지 못했습니다.")
    if r.status_code != 200:
        raise _NoText(f"사내 OCR 서버 오류({r.status_code}).")
    try:
        body = r.json()
        return body.get("markdown") or body.get("text") or "", bool(body.get("truncated"))
    except ValueError:
        return r.text, False


def _extract(ctx, f, data) -> tuple[str, bool, str]:
    """(md, 일부만, 방법). 서버 안에서만: 텍스트 → MarkItDown → 재시도 → (사내 OCR 서버). 못 하면 _NoText."""
    ext = f["ext"]
    if ext in (".txt", ".md"):
        return _text(data), False, "text"
    if ext in IMAGE_TYPES:                                  # 사진: 변환·OCR 모두 하지 않음(v4.65)
        raise _NoText("image")
    if locked(ext, data):
        raise _Locked()
    why = "글자를 뽑지 못했습니다"
    if ext in doc_convert.CONVERTIBLE:
        md, how, why = doc_convert.to_markdown(ext, data)
        if md:
            return md, False, how
    if ctx.settings.ocr_url:
        md, cut = _ocr_server(ctx, f, data)
        if md.strip():
            return md, cut, "ocr_server"
        why = "사내 OCR 서버 결과에 글자가 없습니다"
    raise _NoText(why)


def _fail(ctx, f, note, code, room):
    f = _update(ctx, f["id"], status="실패", note=note, fail=code)
    if room:
        hint = "암호를 해제한 파일로 다시 올려 주세요" if code == "locked" else "[다시 처리]로 재시도할 수 있습니다"
        P.sys(ctx, f["pid"], f"문서 처리 실패 · {f['title']} · {hint}", f["th"], True, ref={"type": "file", "id": f["id"]})
    return f


def process(ctx, fid: str) -> dict:
    """처리 1회 = 시도 1번. 일시 오류면 MAX_TRIES 번까지 다시 시도하고, 그래도 안 되면 '실패'(v4.71).
    암호 걸린 파일은 다시 해도 같으므로 바로 '실패(암호)'."""
    while True:
        f = ctx.repo.get(_coll(ctx, fid), fid)
        if not f:
            return f
        tries = int(f.get("tries") or 0) + 1
        _update(ctx, fid, status="처리 중", note="", tries=tries, started=ctx.clock.now().isoformat(), fail=None)
        try:
            return _process_once(ctx, fid)
        except _Again as e:
            if tries >= MAX_TRIES:
                return _fail(ctx, f, f"{MAX_TRIES}번 시도했지만 처리하지 못해 실패로 끝냈습니다({str(e)[:120]}). 원본은 저장되어 있습니다.",
                             "tries", _coll(ctx, fid) == "pjt_files")
            _update(ctx, fid, status="대기", note=f"다시 시도하는 중({tries}/{MAX_TRIES})")
            time.sleep(RETRY_WAIT)


def _process_once(ctx, fid: str) -> dict:
    """① 텍스트화(md, 서버 안에서만, AI OCR 없음) → ② md 앞부분으로 300자 요약(AI 처리일 때).
    글자를 못 뽑으면(스캔 PDF·사진) 상태 '텍스트 없음' 으로 두고 요약도 하지 않는다. 원본은 항상 남는다."""
    from app.agent.client import AIError
    f = ctx.repo.get(_coll(ctx, fid), fid)
    room = _coll(ctx, fid) == "pjt_files"          # PJT 방이면 결과를 방에 안내(my AI 는 화면이 카드 상태를 다시 읽음)
    try:
        data = _fpath(ctx, f, f["ext"]).read_bytes()
    except FileNotFoundError:
        return _fail(ctx, f, GONE, "gone", room)
    except OSError as e:
        raise _Again(f"저장소 읽기 오류: {type(e).__name__}")
    md, note, truncated = "", "", False
    try:
        md, truncated, how = _extract(ctx, f, data)
        if truncated:
            note = "문서가 길어 일부만 변환되었습니다."
        md = md.strip()
        if not md:
            raise _Skip("문서에서 텍스트를 찾지 못했습니다.")
        _fpath(ctx, f, ".md").write_text(md, encoding="utf-8")
        _update(ctx, fid, md_chars=len(md), truncated=truncated, md_by=how)
        if not f.get("ai"):
            raise _Skip("AI 처리 안 함: 텍스트(md)만 서버에서 만들었습니다(외부 전송 없음).")
        if not hub.client(ctx, "summary"):
            raise _Skip("텍스트(md)는 만들었지만 AI가 연결되지 않아 요약은 하지 않았습니다.")
        src = md[:MD_FOR_SUMMARY]
        if len(md) > MD_FOR_SUMMARY:
            note = (note + " " if note else "") + f"요약은 앞부분 {MD_FOR_SUMMARY:,}자 기준입니다."
        r = _ai_call(ctx, f["by"], "doc_summary", SUM_SYSTEM, f"문서 제목: {f['title']}\n\n<document>\n{src}\n</document>", 800)
        summary = re.sub(r"\s+", " ", (r.get("text") or "")).strip()
        if len(summary) > SUMMARY_MAX:
            summary = summary[:SUMMARY_MAX - 1].rstrip() + "…"
        f = _update(ctx, fid, status="완료", summary=summary, note=note.strip(), ai_by=r.get("by"))
        if room:
            P.sys(ctx, f["pid"], f"문서 처리 완료 · {f['title']} · md 변환 {len(md):,}자 · 300자 요약 등록", f["th"], ref={"type": "file", "id": f["id"]})
    except _Locked:
        return _fail(ctx, f, LOCKED_NOTE, "locked", room)
    except _NoText as e:
        if f["ext"] in IMAGE_TYPES:
            f = _update(ctx, fid, status="텍스트 없음", summary="", note=IMAGE_NOTE)
            if room:
                P.sys(ctx, f["pid"], f"사진 저장 · {f['title']} · 사진·이미지는 md 변환·요약을 하지 않습니다(원본만 보관)", f["th"], True, ref={"type": "file", "id": f["id"]})
            return f
        f = _update(ctx, fid, status="텍스트 없음", summary="",
                    note=f"{e}. 스캔 문서·사진은 AI OCR 을 쓰지 않아(토큰 절감) 글자를 뽑지 않습니다. 원본은 저장되어 있습니다.")
        if room:
            P.sys(ctx, f["pid"], f"텍스트 없음 · {f['title']} · 글자가 있는 PDF·DOCX·PPTX·XLSX 로 올리면 변환·요약됩니다", f["th"], True, ref={"type": "file", "id": f["id"]})
    except _Skip as e:
        f = _update(ctx, fid, status="저장됨", note=str(e))
    except (AIError, AppError, OSError, ValueError, zipfile.BadZipFile, ElementTree.ParseError) as e:
        msg = getattr(e, "message", None) or str(e) or type(e).__name__
        f = _fail(ctx, f, f"처리 실패: {msg[:160]}", "error", room)
    except Exception as e:                   # 예상 못 한 오류: '처리 중' 에 멈추지 않게 다시 시도 → 횟수 넘으면 실패
        raise _Again(type(e).__name__)
    return f


def heal(ctx, f) -> dict:
    """'대기·처리 중' 이 STALE_MIN 분 넘게 그대로면(서버가 처리 도중 재시작·중단) 다시 시도하거나, 횟수를 넘었으면 실패로 끝낸다."""
    if f.get("status") not in ("대기", "처리 중"):
        return f
    try:
        since = datetime.fromisoformat(f.get("started") or f["t"])
        if since.tzinfo is None:
            since = since.replace(tzinfo=ctx.clock.now().tzinfo)
    except (KeyError, TypeError, ValueError):
        return f
    if ctx.clock.now() - since < timedelta(minutes=STALE_MIN):
        return f
    if int(f.get("tries") or 0) >= MAX_TRIES:
        return _fail(ctx, f, f"{MAX_TRIES}번 시도했지만 처리가 끝나지 않아 실패로 끝냈습니다. 원본은 저장되어 있습니다.", "tries", _coll(ctx, f["id"]) == "pjt_files")
    f = _update(ctx, f["id"], status="대기", started=ctx.clock.now().isoformat(), note="멈춘 처리를 다시 시작했습니다.")
    threading.Thread(target=_safe_process, args=(ctx, f["id"]), daemon=True).start()
    return f


def _safe_process(ctx, fid):
    try:
        process(ctx, fid)
    except Exception as e:                   # 스레드 안 오류는 로그만(상태는 다음 heal 이 정리)
        print(f"[doc-process] {fid} {type(e).__name__}")


def _get(ctx, fid, user):
    f = ctx.repo.get(_coll(ctx, fid), fid)
    if not f:
        raise not_found("문서를 찾을 수 없습니다.")
    if _coll(ctx, fid) == "my_files":
        if f["by"] != user["id"]:
            raise not_found("문서를 찾을 수 없습니다.")      # 개인 문서는 본인만(존재도 숨김)
    else:
        P.guard_view(ctx, f["pid"], user)
    return f


def reprocess(ctx, fid, user) -> dict:
    f = _get(ctx, fid, user)
    if _coll(ctx, fid) == "pjt_files":
        p = P.guard_write(ctx, f["pid"], user)
        if f["by"] != user["id"] and P.acting_role(p, user) != "PM":
            raise forbidden("올린 사람이나 PM만 다시 처리할 수 있습니다.")
    if f["status"] in ("대기", "처리 중"):
        raise conflict("이미 처리 중입니다.")
    if f["ext"] in IMAGE_TYPES:
        raise bad_request(IMAGE_NOTE, "doc_image")
    if f.get("fail") == "locked":
        raise bad_request(LOCKED_NOTE, "doc_locked")
    return pub(_update(ctx, fid, ai=True, status="대기", note="", tries=0, fail=None))   # 사람이 다시 누르면 횟수를 새로 센다


GONE = "원본 파일이 서버 저장소에 남아 있지 않습니다(영구 저장소로 옮기기 전, 서버 재시작 때 지워진 파일). 다시 올려 주세요."


def original(ctx, fid, user):
    f = _get(ctx, fid, user)
    path = _fpath(ctx, f, f["ext"])
    if not path.exists():
        raise AppError(404, "doc_gone", GONE)
    return path, f["name"], TYPES[f["ext"]]


def markdown(ctx, fid, user) -> dict:
    f = _get(ctx, fid, user)
    p = _fpath(ctx, f, ".md")
    if not p.exists():
        if f.get("md_chars") and not _fpath(ctx, f, f["ext"]).exists():
            raise AppError(404, "doc_gone", GONE)
        raise not_found("아직 텍스트(md)가 없습니다.")
    return {"id": fid, "title": f["title"], "md": p.read_text(encoding="utf-8"), "truncated": bool(f.get("truncated"))}


def list_files(ctx, pid) -> list:
    return [pub(heal(ctx, f)) for f in ctx.repo.find("pjt_files", where={"pid": pid}, order_by="t")]


# ---------- my AI 개인 문서 ----------
MY_MAX = 200                     # 사람당 보관 개수


def my_upload(ctx, user, name: str, title: str, data: bytes, ai: bool = True) -> dict:
    """my AI 대화창에 올린 개인 문서. 처리(OCR → md → 300자 요약)는 PJT 증빙과 같다. 본인만 본다."""
    name, ext, title = _validate(name, title, data)
    ai = bool(ai) and ext not in IMAGE_TYPES
    if len(ctx.repo.find("my_files", where={"by": user["id"]})) >= MY_MAX:
        raise conflict(f"개인 문서는 {MY_MAX}개까지 보관할 수 있습니다.", "doc_limit")
    with ctx.repo.atomic():
        f = ctx.repo.add("my_files", {"title": title, "name": name, "ext": ext, "size": len(data), "by": user["id"], "t": P.now(ctx), "ai": bool(ai),
                                      "status": "대기", "summary": "", "note": "", "dir": UP.day_dir(ctx, user["id"])}, prefix="mf_")
        f = ctx.repo.update("my_files", f["id"], {"stem": UP.stem(name, f["id"])})
        path = _fpath(ctx, f, ext)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return pub(f)


def my_get(ctx, fid, user) -> dict:
    return pub(heal(ctx, _get(ctx, fid, user)))


def my_delete(ctx, fid, user) -> dict:
    """내 문서 영구 삭제(v4.72): 올린 본인만. 원본·md 파일을 지우고 기록도 지운다(되돌릴 수 없음). 감사 기록엔 제목·파일명만 남긴다."""
    f = _get(ctx, fid, user)
    if _coll(ctx, fid) != "my_files":
        raise forbidden("내 문서만 여기서 삭제할 수 있습니다.")
    for ext in (f["ext"], ".md"):
        try:
            _fpath(ctx, f, ext).unlink()
        except FileNotFoundError:
            pass                                               # 서버 재시작 등으로 이미 없으면 기록만 지운다
    with ctx.repo.atomic():
        ctx.repo.delete("my_files", fid)
        record(ctx, user, "내 문서 삭제", None, f"{f['title']} · {f['name']}")
    return {"ok": True, "id": fid}


def my_list(ctx, user) -> list:
    """내 문서 목록(v4.66, 최신순). stored = 원본이 서버 저장소에 남아 있는지(없으면 화면에서 '파일 없음'으로 표시)."""
    rows = ctx.repo.find("my_files", where={"by": user["id"]}, order_by="t", desc=True)
    return [{**pub(f), "stored": _fpath(ctx, f, f["ext"]).exists()} for f in (heal(ctx, x) for x in rows)]


# ---------- 텍스트 구간 요약(my AI: 범위 지정) ----------
TEXT_SYSTEM = (f"너는 업무 텍스트 요약기다. 사용자가 범위를 지정해 보낸 글을 한국어 {SUMMARY_MAX}자 이내 한 문단으로 요약한다. "
               "핵심 결론·숫자(금액·수량·날짜)·할 일을 우선하고, 글에 없는 내용은 덧붙이지 않는다. 머리말 없이 요약문만 출력한다.")
TEXT_MIN = 20


def summarize_text(ctx, user, text: str) -> dict:
    from app.agent.client import AIError
    text = str(text or "").strip()
    limit = ctx.settings.ai_paste_chars
    if len(text) < TEXT_MIN:
        raise bad_request(f"요약할 범위를 {TEXT_MIN}자 이상 지정하세요.", "sum_short")
    if len(text) > limit:
        raise bad_request(f"한 번에 {limit:,}자까지 요약할 수 있습니다(지금 {len(text):,}자). 범위를 나눠 지정하세요.", "sum_long")
    if not hub.client(ctx, "summary"):
        raise AppError(503, "ai_off", "요약에 배정된 AI 연결이 없어 요약할 수 없습니다(설정 > AI·MCP 연결 > AI 연결).")
    try:
        r = _ai_call(ctx, user["id"], "text_summary", TEXT_SYSTEM, f"<text>\n{text}\n</text>", 800)
    except _Skip as e:
        raise AppError(429, "ai_limit", str(e))
    except AIError as e:
        raise AppError(502, "ai_error", f"요약에 실패했습니다: {str(e)[:120]}")
    summary = re.sub(r"\s+", " ", (r.get("text") or "")).strip()
    if len(summary) > SUMMARY_MAX:
        summary = summary[:SUMMARY_MAX - 1].rstrip() + "…"
    return {"summary": summary, "chars": len(text)}
