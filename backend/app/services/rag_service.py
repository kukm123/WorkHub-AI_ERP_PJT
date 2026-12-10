"""RAG 자료: 자료 1개 = 제목 + 요약 + 파일 최대 10개(같은 주제의 자료 묶음). 사용자별 개인 자료.
파일 형식 txt·md·pdf·doc·docx, 파일당 최대 10MB. 지금은 저장·관리만 한다(본문 추출·색인은 RAG 연동 단계에서).
컬렉션: rag_sets(제목·요약) · rag_files(파일 메타). 파일 본문은 UPLOAD_DIR/rag/<uid>/<파일id><확장자> 에 저장.
구현 시점: Phase 6(RAG)
"""
import io
import os
import zipfile
from pathlib import Path

from app.services import upload_paths as UP
from app.errors import AppError, bad_request, conflict, not_found

MAX_FILES = 10                      # 자료 1개당 파일 수
MAX_BYTES = 10 * 1024 * 1024        # 파일당 크기
MAX_SETS = 30                       # 사용자당 자료 수
EXTS = (".txt", ".md", ".pdf", ".doc", ".docx")


def _own(ctx, user, sid):
    s = ctx.repo.get("rag_sets", sid)
    if not s or s["uid"] != user["id"]:
        raise not_found("자료를 찾을 수 없습니다.")
    return s


def _files(ctx, sid):
    return sorted(ctx.repo.find("rag_files", {"set": sid}), key=lambda f: f["created_at"])


def _pub_file(f):
    return {"id": f["id"], "name": f["name"], "size": f["size"], "ext": f["ext"], "created_at": f["created_at"]}


def _pub(ctx, s):
    return {"id": s["id"], "title": s["title"], "summary": s["summary"], "created_at": s["created_at"], "files": [_pub_file(f) for f in _files(ctx, s["id"])]}


def _text(title, summary):
    title, summary = str(title or "").strip(), str(summary or "").strip()
    if not title or len(title) > 80:
        raise bad_request("제목을 입력하세요(80자 이하).")
    if len(summary) < 2 or len(summary) > 500:
        raise bad_request("요약을 입력하세요(2~500자).")
    return title, summary


def list_sets(ctx, user):
    return [_pub(ctx, s) for s in sorted(ctx.repo.find("rag_sets", {"uid": user["id"]}), key=lambda s: s["created_at"], reverse=True)]


def create_set(ctx, user, title, summary):
    title, summary = _text(title, summary)
    if len(ctx.repo.find("rag_sets", {"uid": user["id"]})) >= MAX_SETS:
        raise conflict(f"자료는 최대 {MAX_SETS}개까지 만들 수 있습니다.", "rag_limit")
    s = ctx.repo.add("rag_sets", {"uid": user["id"], "title": title, "summary": summary, "created_at": ctx.clock.now().isoformat()}, prefix="rg_")
    return _pub(ctx, s)


def update_set(ctx, user, sid, title, summary):
    _own(ctx, user, sid)
    title, summary = _text(title, summary)
    return _pub(ctx, ctx.repo.update("rag_sets", sid, {"title": title, "summary": summary}))


def _path(ctx, f) -> Path:
    """v4.69: [사용자id]/[yymmdd]/[원본이름__파일ID].확장자. 예전 기록(dir 없음)은 rag/[사용자id]/[파일ID].확장자."""
    if f.get("dir"):
        return Path(ctx.settings.upload_dir) / f["dir"] / f"{f['stem']}{f['ext']}"
    return Path(ctx.settings.upload_dir) / "rag" / f["uid"] / f"{f['id']}{f['ext']}"


def delete_set(ctx, user, sid):
    _own(ctx, user, sid)
    for f in _files(ctx, sid):
        _drop(ctx, user, f)
    ctx.repo.delete("rag_sets", sid)


def _drop(ctx, user, f):
    try:
        _path(ctx, f).unlink(missing_ok=True)
    except OSError:
        pass
    ctx.repo.delete("rag_files", f["id"])


def _check_content(ext: str, data: bytes) -> None:
    """확장자와 실제 내용이 맞는지 가볍게 확인한다(이름만 바꾼 다른 파일 차단)."""
    if not data:
        raise bad_request("빈 파일입니다.")
    if ext == ".pdf" and not data.startswith(b"%PDF"):
        raise bad_request("PDF 파일이 아닙니다.")
    if ext == ".doc" and not data.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        raise bad_request("DOC 파일이 아닙니다.")
    if ext == ".docx":
        try:
            ok = "word/document.xml" in zipfile.ZipFile(io.BytesIO(data)).namelist()
        except zipfile.BadZipFile:
            ok = False
        if not ok:
            raise bad_request("DOCX 파일이 아닙니다.")
    if ext in (".txt", ".md"):
        if b"\x00" in data[:4096]:
            raise bad_request("텍스트 파일이 아닙니다.")
        for enc in ("utf-8", "cp949"):
            try:
                data.decode(enc)
                return
            except UnicodeDecodeError:
                continue
        raise bad_request("텍스트 인코딩을 읽을 수 없습니다(UTF-8 또는 CP949).")


def add_file(ctx, user, sid, name: str, data: bytes):
    _own(ctx, user, sid)
    name = os.path.basename(str(name or "").replace("\\", "/")).strip()[:120]
    ext = os.path.splitext(name)[1].lower()
    if not name or ext not in EXTS:
        raise bad_request("허용 형식은 txt, md, pdf, doc, docx 입니다.", "rag_ext")
    if len(data) > MAX_BYTES:
        raise AppError(413, "rag_too_large", f"파일은 {MAX_BYTES // 1024 // 1024}MB 이하여야 합니다.")
    _check_content(ext, data)
    with ctx.repo.atomic():
        if len(_files(ctx, sid)) >= MAX_FILES:
            raise conflict(f"한 자료에는 파일을 최대 {MAX_FILES}개까지 올릴 수 있습니다.", "rag_files_limit")
        f = ctx.repo.add("rag_files", {"set": sid, "uid": user["id"], "name": name, "size": len(data), "ext": ext,
                                       "created_at": ctx.clock.now().isoformat(), "dir": UP.day_dir(ctx, user["id"])}, prefix="rf_")
        f = ctx.repo.update("rag_files", f["id"], {"stem": UP.stem(name, f["id"])})
        p = _path(ctx, f)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
    return _pub_file(f)


def delete_file(ctx, user, sid, fid):
    _own(ctx, user, sid)
    f = ctx.repo.get("rag_files", fid)
    if not f or f["set"] != sid:
        raise not_found("파일을 찾을 수 없습니다.")
    _drop(ctx, user, f)
