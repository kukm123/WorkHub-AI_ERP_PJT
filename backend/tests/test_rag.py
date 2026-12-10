"""RAG 자료: 자료(제목+요약) 1개에 파일 최대 10개, txt·md·pdf·doc·docx 만, 본인 자료만."""
import io
import zipfile
from urllib.parse import quote

import pytest

PDF = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"
DOC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 64


def docx_bytes():
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("word/document.xml", "<w:document/>")
        z.writestr("[Content_Types].xml", "<Types/>")
    return b.getvalue()


@pytest.fixture(autouse=True)
def tmp_uploads(ctx, tmp_path):
    object.__setattr__(ctx.settings, "upload_dir", str(tmp_path))
    return tmp_path


def up(client, h, sid, name, data):
    return client.post(f"/rag/{sid}/files", headers={**h, "X-Filename": quote(name), "Content-Type": "application/octet-stream"}, content=data)


def make(client, h, title="근태 규정", summary="사내 근태·휴가 규정 모음"):
    return client.post("/rag", headers=h, json={"title": title, "summary": summary}).json()


def day(root):
    """v4.69 저장 구조: [사용자id]/[yymmdd]/ — 테스트는 하루 폴더 하나."""
    ds = list((root / "u_me").iterdir())
    assert len(ds) == 1 and len(ds[0].name) == 6 and ds[0].name.isdigit(), ds
    return ds[0]


def test_set_requires_title_and_summary(client, auth):
    h = auth("u_me")
    assert client.post("/rag", headers=h, json={"title": "", "summary": "요약"}).status_code == 400
    assert client.post("/rag", headers=h, json={"title": "제목", "summary": ""}).status_code == 400
    assert client.post("/rag", headers=h, json={"title": "x" * 81, "summary": "요약"}).status_code == 400
    s = make(client, h)
    assert s["title"] == "근태 규정" and s["files"] == []
    assert client.patch(f"/rag/{s['id']}", headers=h, json={"title": "새 제목", "summary": "새 요약"}).json()["title"] == "새 제목"


def test_upload_allowed_types_and_content_checks(client, auth, tmp_uploads):
    h = auth("u_me")
    sid = make(client, h)["id"]
    ok = [("규정.txt", "근무 규정 한글".encode()), ("readme.md", b"# title\n"), ("a.pdf", PDF), ("b.doc", DOC), ("c.docx", docx_bytes()), ("옛파일.txt", "한글".encode("cp949"))]
    for name, data in ok:
        r = up(client, h, sid, name, data)
        assert r.status_code == 200 and r.json()["name"] == name, (name, r.text)
    assert [f["ext"] for f in client.get("/rag", headers=h).json()["sets"][0]["files"]] == [".txt", ".md", ".pdf", ".doc", ".docx", ".txt"]
    assert len(list(day(tmp_uploads).iterdir())) == 6                       # 실제 파일이 저장됨
    for name, data in (("x.exe", b"MZ"), ("x.hwp", b"abc"), ("noext", b"abc"), ("fake.pdf", b"not a pdf"), ("fake.docx", b"PK\x03\x04junk"),
                       ("fake.doc", b"plain"), ("bin.txt", b"ab\x00cd"), ("empty.txt", b"")):
        assert up(client, h, sid, name, data).status_code == 400, name


def test_max_10_files_per_set_and_size_limit(client, auth):
    h = auth("u_me")
    sid, other = make(client, h)["id"], make(client, h, "다른 자료", "다른 요약")["id"]
    for i in range(10):
        assert up(client, h, sid, f"f{i}.txt", b"hello").status_code == 200
    r = up(client, h, sid, "f10.txt", b"hello")
    assert r.status_code == 409 and r.json()["error"]["code"] == "rag_files_limit"
    assert up(client, h, other, "ok.txt", b"hello").status_code == 200                      # 다른 자료는 따로 10개
    big = up(client, h, other, "big.txt", b"a" * (10 * 1024 * 1024 + 1))
    assert big.status_code == 413 and big.json()["error"]["code"] == "rag_too_large"


def test_delete_file_and_set_remove_stored_files_and_privacy(client, auth, tmp_uploads):
    me, jh = auth("u_me"), auth("u_jh")
    s = make(client, me)
    f = up(client, me, s["id"], "a.txt", b"hello").json()
    assert client.get("/rag", headers=jh).json()["sets"] == []                                # 남의 자료는 보이지 않음
    assert client.patch(f"/rag/{s['id']}", headers=jh, json={"title": "t", "summary": "ss"}).status_code == 404
    assert up(client, jh, s["id"], "x.txt", b"hi").status_code == 404
    assert client.delete(f"/rag/{s['id']}/files/{f['id']}", headers=jh).status_code == 404
    assert client.delete(f"/rag/{s['id']}/files/{f['id']}", headers=me).status_code == 200
    assert list(day(tmp_uploads).iterdir()) == []
    up(client, me, s["id"], "b.md", b"# x")
    assert client.delete(f"/rag/{s['id']}", headers=me).status_code == 200
    assert client.get("/rag", headers=me).json()["sets"] == [] and list(day(tmp_uploads).iterdir()) == []


def test_filename_path_is_sanitized(client, auth, tmp_uploads):
    h = auth("u_me")
    sid = make(client, h)["id"]
    r = up(client, h, sid, "../../evil/규정.txt", b"hello")
    assert r.status_code == 200 and r.json()["name"] == "규정.txt"
    assert all(p.parent == day(tmp_uploads) for p in day(tmp_uploads).iterdir())
    assert [p.name.split("__")[0] for p in day(tmp_uploads).iterdir()] == ["규정"]            # 원본이름__파일ID.확장자
