"""자동 출퇴근(A안) 규칙 — 순수 함수(DB·HTTP 의존 없음). 개발 계획서 4.9.
- 설정 = 회사 기본값(관리자) 위에 개인 설정(본인)을 덮어쓴 것. 개인은 시각을 직접 정할 수도 있다(예: 출근 08:30 부터 10분마다).
- 시점 표기: "HH:MM"(절대 시각) 또는 "-30"·"0"·"+30"(근로제도 출근·퇴근 기준 시각에서 몇 분 앞뒤).
- 설정 명령(/자동출퇴근 인자, my AI 가 자연어를 이 형식으로 바꾼다):
    켜기 · 끄기 · 알림만(자동 기록 안 함) · 자동기록 · 알림켜기 · 알림끄기 · 거래처허용 · 거래처제외 · 기본값
    출근=시점~시점/간격  퇴근=시점~시점/간격   (끝 시점·간격은 생략 가능: 출근=08:30~/10 → 08:30 부터 기준 시각까지 10분마다)
    맨 앞에 '회사' 를 붙이면 회사 기본값(관리자만).
구현 시점: v4.43 (Phase 10 자동 출퇴근 A안)
"""
import re

DEFAULTS = {"on": False, "notify": True, "record": True, "client": True,
            "in": {"from": "-30", "to": "0", "every": 5},
            "out": {"from": "-30", "to": "+30", "every": 10}}
EVERY = (5, 10, 15, 20, 25, 30)
MAX_SPAN = 180            # 확인 구간 최대 길이(분)
MAX_OFF = 180             # 기준 시각에서 앞뒤 최대(분)
KIND_NAME = {"in": "출근", "out": "퇴근"}
_POINT = re.compile(r"^(?:([01]?\d|2[0-3]):([0-5]\d)|([+-]?\d{1,3}))$")
_WIN = re.compile(r"^(출근|퇴근)=([^~/]*)(?:~([^/]*))?(?:/(\d{1,2})분?)?$")
FLAGS = {"켜기": ("on", True), "끄기": ("on", False), "알림만": ("record", False), "자동기록": ("record", True),
         "알림켜기": ("notify", True), "알림끄기": ("notify", False), "거래처허용": ("client", True), "거래처제외": ("client", False)}


def hm_min(s: str) -> int:
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def min_hm(n: int) -> str:
    n %= 24 * 60
    return f"{n // 60:02d}:{n % 60:02d}"


def merge(company: dict | None, personal: dict | None) -> dict:
    out = {k: (dict(v) if isinstance(v, dict) else v) for k, v in DEFAULTS.items()}
    for src in (company or {}, personal or {}):
        for k, v in src.items():
            if k in ("in", "out") and isinstance(v, dict):
                out[k].update({kk: vv for kk, vv in v.items() if kk in ("from", "to", "every")})
            elif k in ("on", "notify", "record", "client"):
                out[k] = bool(v)
    return out


def _point(raw: str) -> str:
    s = (raw or "").strip()
    m = _POINT.match(s)
    if not m:
        raise ValueError(f"시점 '{raw}'을(를) 이해하지 못했습니다. 08:30 처럼 시각이나 -30·+30 처럼 기준 시각 앞뒤 분으로 적으세요.")
    if m.group(1) is not None:
        return f"{int(m.group(1)):02d}:{m.group(2)}"
    n = int(m.group(3))
    return ("+" if n > 0 else "") + str(n)


def parse(args: str) -> tuple[str, dict]:
    """설정 명령 → (범위 'me'|'company', 바꿀 값). 빈 인자면 ('me', {}) = 보기."""
    toks = (args or "").split()
    scope = "me"
    if toks and toks[0] == "회사":
        scope, toks = "company", toks[1:]
    patch: dict = {}
    for t in toks:
        if t == "기본값":
            patch["_reset"] = True
        elif t in FLAGS:
            k, v = FLAGS[t]
            patch[k] = v
        else:
            m = _WIN.match(t)
            if not m:
                raise ValueError(f"'{t}'을(를) 이해하지 못했습니다. 예: 켜기, 출근=08:30~/10, 퇴근=-30~+30/10, 거래처제외, 알림만")
            kind = "in" if m.group(1) == "출근" else "out"
            w = {}
            if m.group(2).strip():
                w["from"] = _point(m.group(2))
            if m.group(3) is not None:
                w["to"] = _point(m.group(3)) if m.group(3).strip() else ("0" if kind == "in" else "+30")
            if m.group(4):
                w["every"] = int(m.group(4))
            patch[kind] = w
    return scope, patch


def apply(cur: dict | None, patch: dict) -> dict:
    """저장된 설정(덮어쓸 값만 있는 dict)에 바꿀 값을 합친다."""
    out = {} if patch.get("_reset") else {k: (dict(v) if isinstance(v, dict) else v) for k, v in (cur or {}).items()}
    for k, v in patch.items():
        if k == "_reset":
            continue
        if k in ("in", "out"):
            out[k] = {**out.get(k, {}), **v}
        else:
            out[k] = v
    return out


def resolve(point: str, base: int) -> int:
    return hm_min(point) if ":" in str(point) else base + int(point)


def windows(eff: dict, start: str, end: str) -> dict:
    """{'in': (시작분, 끝분, 간격), 'out': (...)} — 근로제도 출근·퇴근 기준 시각(HH:MM) 기준."""
    out = {}
    for kind, base in (("in", hm_min(start)), ("out", hm_min(end))):
        w = eff[kind]
        out[kind] = (resolve(w["from"], base), resolve(w["to"], base), int(w["every"]))
    return out


def validate(eff: dict, start: str, end: str) -> None:
    for kind, (a, b, every) in windows(eff, start, end).items():
        name = KIND_NAME[kind]
        if every not in EVERY:
            raise ValueError(f"{name} 확인 간격은 5~30분(5분 단위)만 됩니다.")
        if b <= a:
            raise ValueError(f"{name} 확인 구간의 끝({min_hm(b)})이 시작({min_hm(a)})보다 늦어야 합니다.")
        if b - a > MAX_SPAN:
            raise ValueError(f"{name} 확인 구간은 최대 {MAX_SPAN // 60}시간입니다.")
        base = hm_min(start if kind == "in" else end)
        if abs(a - base) > MAX_OFF or abs(b - base) > MAX_OFF:
            raise ValueError(f"{name} 확인 구간은 기준 시각 앞뒤 {MAX_OFF // 60}시간 안이어야 합니다.")


def describe(eff: dict, start: str, end: str) -> list[str]:
    w = windows(eff, start, end)
    lines = [f"자동 출퇴근: {'켜짐' if eff['on'] else '꺼짐'}" + ("" if eff["record"] else " (알림만, 자동 기록 안 함)")]
    for kind in ("in", "out"):
        a, b, every = w[kind]
        lines.append(f"{KIND_NAME[kind]} 확인: {min_hm(a)}~{min_hm(b)} · {every}분마다")
    lines.append(f"거래처: {'직출근·직퇴근으로 자동 기록' if eff['client'] else '자동 기록 안 함'} · 알림: {'받음' if eff['notify'] else '안 받음'}")
    return lines


def in_window(eff: dict, start: str, end: str, kind: str, now_min: int) -> bool:
    a, b, _ = windows(eff, start, end)[kind]
    return a <= now_min <= b


def notify_points(eff: dict, start: str, end: str) -> list[tuple[str, int, str]]:
    """(키, 분, 종류) — 출근: 구간 시작·끝 5분 전, 퇴근: 기준 시각·구간 끝(아직이면 '수동으로')."""
    w = windows(eff, start, end)
    a, b, _ = w["in"]
    pts = [("in_start", a, "in")]
    if b - 5 > a:
        pts.append(("in_last", b - 5, "in"))
    oa, ob, _ = w["out"]
    base = hm_min(end)
    pts.append(("out_start", max(oa, min(base, ob)), "out"))
    pts.append(("out_end", ob, "out_miss"))
    return pts
