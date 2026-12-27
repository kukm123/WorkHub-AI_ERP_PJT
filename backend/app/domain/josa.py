"""받침을 보고 조사를 고른다: 연차를 · 시간을 · 업무 기록이 · 날짜와 시간을. '을(를)'처럼 둘 다 쓰지 않는다."""
import re


def final(word: str) -> bool:
    """마지막 글자에 받침이 있나. 괄호·따옴표·공백은 건너뛴다. 숫자는 읽는 소리로(1·3·6·7·8·0 은 받침)."""
    w = re.sub(r"\([^)]*\)|[\s'\"”’)\]]+$", "", str(word or "")).rstrip(" '\"”’)]")
    if not w:
        return False
    c = w[-1]
    if "가" <= c <= "힣":
        return (ord(c) - 0xAC00) % 28 != 0
    if c.isdigit():
        return c in "013678"
    if c.isalpha():
        return c.lower() in "lmnr"
    return False


def josa(word: str, pair: str) -> str:
    """josa('연차', '을/를') → '연차를'. pair: 을/를 · 이/가 · 은/는 · 과/와."""
    a, b = pair.split("/")
    return f"{word}{a if final(word) else b}"


def ask_list(labels: list, tail: str = "알려 주세요.") -> str:
    """['반복 끝 날짜', '시간'] → '반복 끝 날짜와 시간을 알려 주세요.'"""
    names = [re.sub(r"\s*\(.*?\)\s*", "", x).strip() for x in labels if x]
    if not names:
        return ""
    if len(names) == 1:
        head = names[0]
    else:
        head = ", ".join(names[:-2] + [josa(names[-2], "과/와") + " " + names[-1]]) if len(names) > 2 else josa(names[0], "과/와") + " " + names[1]
    return f"{josa(head, '을/를')} {tail}"
