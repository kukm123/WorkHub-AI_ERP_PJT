"""주소 검색(지오코딩) 프록시: 입력 보정·정확도 표시·카카오 우선·관리자만."""
import httpx
import pytest

from app.services import geo_service as g


def test_variants_fix_korean_address_forms():
    v = g.variants("성남시 분당구 대왕판교로 645번길 12")
    assert v[0] == "성남시 분당구 대왕판교로 645번길 12" and "성남시 분당구 대왕판교로645번길 12" in v and "성남시 분당구 대왕판교로645번길" in v
    assert "서울 영등포구 당산동 121-3" in g.variants("서울 영등포구 당산동 121-3번지") and "서울 영등포구 당산동" in g.variants("서울 영등포구 당산동 121-3번지")


@pytest.fixture
def fake(monkeypatch):
    calls = []

    def handler(req):
        calls.append(req)
        q = req.url.params.get("q") or req.url.params.get("query")
        if "kakao" in req.url.host:
            if req.url.path.endswith("address.json"):
                return httpx.Response(200, json={"documents": [{"address_name": "서울 영등포구 당산동3가 385", "address_type": "REGION_ADDR", "x": "126.9", "y": "37.53",
                                                                "road_address": {"address_name": "서울 영등포구 당산로 123", "building_name": "당산빌딩"}}]})
            return httpx.Response(200, json={"documents": [{"place_name": "대성건설", "road_address_name": "서울 영등포구 당산로 1", "x": "126.91", "y": "37.54"}]})
        if q == "성남시 분당구 대왕판교로 645번길 12":
            return httpx.Response(200, json=[])
        return httpx.Response(200, json=[{"lat": "37.4", "lon": "127.1", "name": "대왕판교로645번길", "display_name": "대왕판교로645번길, 삼평동, 분당구, 성남시", "addresstype": "road"}])

    monkeypatch.setattr(g, "HTTP", httpx.Client(transport=httpx.MockTransport(handler)))
    monkeypatch.setattr(g, "_last", [0.0])
    monkeypatch.setattr(g.time, "sleep", lambda s: None)
    g._cache.clear()
    return calls


def test_osm_retries_with_normalized_query_and_marks_precision(client, auth, fake):
    r = client.get("/geo/search", params={"q": "성남시 분당구 대왕판교로 645번길 12"}, headers=auth("u_fm")).json()
    assert r["provider"] == "osm" and r["results"][0]["precision"] == "road" and r["results"][0]["lat"] == 37.4
    assert len(r["tried"]) == 2                                                           # 원문 실패 → '645번길' 붙여 재시도
    assert all("kakao" not in c.url.host for c in fake)


def test_kakao_used_when_key_set(client, auth, ctx, fake):
    object.__setattr__(ctx.settings, "kakao_rest_key", "test-key")
    try:
        r = client.get("/geo/search", params={"q": "대성건설"}, headers=auth("u_owner")).json()
    finally:
        object.__setattr__(ctx.settings, "kakao_rest_key", "")
    assert r["provider"] == "kakao" and {x["name"] for x in r["results"]} == {"당산빌딩", "대성건설"}
    assert all(x["precision"] == "exact" for x in r["results"]) and fake[0].headers["authorization"] == "KakaoAK test-key"


def test_geo_search_admin_only_and_short_query(client, auth, fake):
    assert client.get("/geo/search", params={"q": "판교"}, headers=auth("u_me")).status_code == 403
    assert client.get("/geo/search", params={"q": "a"}, headers=auth("u_fm")).json()["results"] == []
