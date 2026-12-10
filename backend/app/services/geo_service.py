"""주소·장소 검색(지오코딩) — 사업장·거래처 지도 선택에서 쓴다. 서버가 대신 호출한다(브라우저 → 외부 직접 호출 없음).
- KAKAO_REST_API_KEY 가 있으면 카카오 로컬 API(주소 검색 → 키워드 검색). 한국 도로명·지번 주소와 상호명을 정확히 찾는다.
- 키가 없으면 OpenStreetMap Nominatim. 한국 데이터가 부족해 입력을 정리해(번길 붙이기·'번지' 제거·끝 번호 떼기) 여러 번 시도한다.
- 결과마다 정확도(exact: 건물·지점 / road: 도로까지 / area: 동·지역까지)를 붙여 화면이 경고를 보여 줄 수 있게 한다.
- 같은 검색어는 잠시 캐시하고, Nominatim 은 이용 정책에 맞춰 초당 1회로 제한한다. 사용자 정보는 보내지 않는다.
구현 시점: Phase 2
"""
import re
import threading
import time

import httpx

HTTP = httpx.Client(timeout=8.0, headers={"User-Agent": "workhub-geocoder/1.0"})
_cache: dict = {}
_lock = threading.Lock()
_last = [0.0]
EXACT = {"building", "house", "amenity", "shop", "office", "tourism", "railway", "leisure", "craft", "historic", "aeroway", "man_made", "place_of_worship"}
ROAD = {"road", "highway"}


def variants(q: str) -> list:
    """한국 주소를 Nominatim 이 알아듣기 쉬운 여러 형태로 바꾼다(원문 먼저)."""
    q = re.sub(r"\s+", " ", q.strip())
    out = [q]
    v = re.sub(r"(\S+?)\s+(\d+)\s*번길", r"\1\2번길", q)          # '대왕판교로 645번길' → '대왕판교로645번길'
    v = re.sub(r"(\d+)\s*번지", r"\1", v)
    v = re.sub(r"\(.*?\)", "", v).strip()                          # 괄호 안 참고 항목 제거
    out.append(v)
    out.append(re.sub(r"\s+\d+(-\d+)?$", "", v))                   # 끝 건물번호·지번 떼고(도로·동 단위라도)
    seen, res = set(), []
    for x in out:
        x = x.strip()
        if x and x not in seen:
            seen.add(x)
            res.append(x)
    return res


def _nominatim(q: str) -> list:
    with _lock:                                                    # 이용 정책: 초당 1회
        wait = 1.05 - (time.time() - _last[0])
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
    r = HTTP.get("https://nominatim.openstreetmap.org/search", params={"format": "jsonv2", "q": q, "countrycodes": "kr", "limit": 6,
                                                                       "accept-language": "ko"})
    r.raise_for_status()
    out = []
    for x in r.json():
        t = x.get("addresstype") or x.get("type") or ""
        cat = x.get("category") or ""
        prec = "exact" if (t in EXACT or cat in EXACT) else "road" if (t in ROAD or cat == "highway") else "area"
        parts = [p.strip() for p in x.get("display_name", "").split(",")]
        out.append({"name": x.get("name") or parts[0], "addr": ", ".join(parts[:5]), "lat": float(x["lat"]), "lng": float(x["lon"]),
                    "precision": prec, "source": "osm"})
    return out


def _kakao(key: str, q: str) -> list:
    h = {"Authorization": "KakaoAK " + key}
    out = []
    a = HTTP.get("https://dapi.kakao.com/v2/local/search/address.json", params={"query": q, "size": 6}, headers=h)
    a.raise_for_status()
    for d in a.json().get("documents", []):
        road = (d.get("road_address") or {}).get("address_name")
        out.append({"name": (d.get("road_address") or {}).get("building_name") or road or d.get("address_name"), "addr": road or d.get("address_name"),
                    "lat": float(d["y"]), "lng": float(d["x"]),
                    "precision": {"REGION": "area", "ROAD": "road"}.get(d.get("address_type"), "exact"), "source": "kakao"})
    k = HTTP.get("https://dapi.kakao.com/v2/local/search/keyword.json", params={"query": q, "size": 6}, headers=h)
    k.raise_for_status()
    for d in k.json().get("documents", []):
        out.append({"name": d.get("place_name"), "addr": d.get("road_address_name") or d.get("address_name"), "lat": float(d["y"]), "lng": float(d["x"]),
                    "precision": "exact", "source": "kakao"})
    return out


def search(ctx, q: str) -> dict:
    q = (q or "").strip()[:100]
    if len(q) < 2:
        return {"q": q, "results": [], "provider": None}
    key = getattr(ctx.settings, "kakao_rest_key", "") or ""
    ck = ("k" if key else "o", q)
    hit = _cache.get(ck)
    if hit and time.time() - hit[0] < 600:
        return hit[1]
    results, tried = [], []
    try:
        if key:
            results = _kakao(key, q)
            tried.append(q)
        if not results:
            for v in variants(q):
                tried.append(v)
                results = _nominatim(v)
                if results and any(r["precision"] != "area" for r in results):
                    break
                if results and v != q:
                    break
    except httpx.HTTPError:
        return {"q": q, "results": [], "provider": "kakao" if key else "osm", "error": "주소 검색 서비스에 연결하지 못했습니다. 지도를 직접 눌러 위치를 정하세요."}
    # 중복 제거(같은 좌표), 정확한 것 먼저
    seen, uniq = set(), []
    for r in sorted(results, key=lambda r: {"exact": 0, "road": 1, "area": 2}[r["precision"]]):
        k2 = (round(r["lat"], 5), round(r["lng"], 5))
        if k2 not in seen:
            seen.add(k2)
            uniq.append(r)
    out = {"q": q, "results": uniq[:8], "provider": "kakao" if key and any(r["source"] == "kakao" for r in uniq) else "osm",
           "tried": tried if len(tried) > 1 else []}
    _cache[ck] = (time.time(), out)
    return out
