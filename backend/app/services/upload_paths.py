"""업로드 파일 저장 경로(v4.69): Firebase Storage 버킷(Cloud Run 볼륨 UPLOAD_DIR)에
[사용자id]/[yymmdd]/[원본이름__문서ID].확장자 와 같은 이름의 .md 를 같은 폴더에 둔다.
- 사용자id = 올린 사람, yymmdd = 올린 날(KST).
- 같은 날 같은 이름을 여러 번 올려도 겹치지 않게 문서ID 를 붙인다. 파일 이름에 쓸 수 없는 글자는 '_' 로 바꾼다.
- 예전 기록(dir·stem 없음)은 각 서비스의 예전 경로 규칙을 그대로 쓴다.
"""
import os
import re

_BAD = re.compile(r'[\\/:*?"<>|\x00-\x1f#\[\]]')


def day_dir(ctx, uid: str) -> str:
    d = ctx.clock.today()                     # YYYY-MM-DD
    return f"{uid}/{d[2:4]}{d[5:7]}{d[8:10]}"


def stem(name: str, fid: str) -> str:
    base = os.path.splitext(os.path.basename(str(name or "")))[0]
    base = re.sub(r"\s+", " ", _BAD.sub("_", base)).strip(" ._")[:60] or "file"
    return f"{base}__{fid}"
