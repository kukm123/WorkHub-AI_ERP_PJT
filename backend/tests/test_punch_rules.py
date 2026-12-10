"""반경 안·밖, 순서 위반, 직출·직퇴 자동 승인, 의심 태그 5종."""
from datetime import timedelta

from app.domain import punch_rules as pr
from app.domain.dates import at_t
from tests.conftest import BUSAN, HQ, samples


def pn(kind="in", dist=10, acc=10, sm=None, t="2026-11-20T09:00", pos=(37.5, 126.9)):
    sm = sm or [{"lat": 37.5, "lng": 126.9 + i * 0.00001, "acc": acc} for i in range(3)]
    return {"kind": kind, "dist": dist, "samples": sm, "pos": {"lat": pos[0], "lng": pos[1]},
            "t": at_t(t[:10], t[11:16])}


def test_flag_out_of_radius_but_not_for_field():
    assert "반경 이탈" in pr.flags_of(300, pn(dist=500), None)
    assert "반경 이탈" not in pr.flags_of(300, pn(kind="field", dist=500), None)


def test_flag_accuracy_spread_and_fixed():
    assert "정확도 불량" in pr.flags_of(300, pn(acc=101), None)
    far = [{"lat": 37.5, "lng": 126.9, "acc": 10}, {"lat": 37.5, "lng": 126.9, "acc": 10}, {"lat": 37.501, "lng": 126.9, "acc": 10}]
    assert "표본 편차" in pr.flags_of(300, pn(sm=far), None)
    same = [{"lat": 37.5, "lng": 126.9, "acc": 1}] * 3
    assert "값 고정" in pr.flags_of(300, pn(sm=same), None)
    same_bad_acc = [{"lat": 37.5, "lng": 126.9, "acc": 5}] * 3
    assert "값 고정" not in pr.flags_of(300, pn(sm=same_bad_acc), None)


def test_flag_impossible_travel():
    prev = pn(t="2026-11-20T09:00", pos=(37.5, 126.9))
    now = pn(t="2026-11-20T10:00", pos=(35.18, 129.07))     # 약 330km / 1시간
    assert "이동 이상" in pr.flags_of(300, now, prev)
    later = pn(t="2026-11-20T18:00", pos=(35.18, 129.07))   # 330km / 9시간 = 37km/h
    assert "이동 이상" not in pr.flags_of(300, later, prev)


def test_open_and_auto_settle_pairs():
    mk = lambda i, k, t, st="정상": {"id": i, "kind": k, "t": at_t("2026-11-20", t), "status": st}
    ps = [mk("a", "dirIn", "09:00", "확인대기"), mk("b", "dirOut", "18:00", "확인대기")]
    assert pr.open_of(ps, at_t("2026-11-20", "12:00"))["id"] == "a"
    assert pr.open_of(ps, at_t("2026-11-20", "19:00")) is None
    assert pr.auto_settle_ids(ps) == ["a"]                  # 직출은 직퇴가 생기면 자동 승인, 직퇴는 다음 출근 전까지 대기
    ps.append(mk("c", "in", "09:00", "정상"))
    ps[2]["t"] += timedelta(days=1)
    assert set(pr.auto_settle_ids(ps)) == {"a", "b"}


def test_rejected_punch_is_ignored_by_open_state():
    ps = [{"id": "a", "kind": "in", "t": at_t("2026-11-20", "09:00"), "status": "반려"}]
    assert pr.open_of(ps, at_t("2026-11-20", "12:00")) is None


# ---- API: 순서·반경·자동 승인 ----
def test_punch_order_and_radius(client, auth):
    h = auth("u_fm")                                      # 일반 근무(위치 제한)
    r = client.post("/attendance/punch", headers=h, json={"kind": "out", "samples": HQ})
    assert r.status_code == 409 and r.json()["error"]["code"] == "no_open_in"
    r = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": BUSAN})
    assert r.status_code == 422 and r.json()["error"]["code"] == "out_of_radius"
    r = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ})
    assert r.status_code == 200 and r.json()["status"] == "정상"
    r = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ})
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_in"
    r = client.post("/attendance/punch", headers=h, json={"kind": "dirOut", "samples": BUSAN})
    assert r.status_code == 200 and r.json()["status"] == "확인대기"


def test_punch_uses_server_time_and_hides_flags(client, auth, ctx):
    h = auth("u_fm")
    r = client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ, "t": "2000-01-01T00:00:00"})
    assert r.json()["t"] == ctx.clock.now().isoformat()
    assert "flags" not in r.json()


def test_direct_punch_pair_auto_approves_previous(client, auth, ctx):
    h = auth("u_me")
    seed_pending = [p for p in ctx.repo.find("punches", {"uid": "u_me", "kind": "dirOut"})][0]
    assert seed_pending["status"] == "확인대기"            # 직퇴는 다음 출근 전까지 대기
    assert client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ}).status_code == 200
    assert ctx.repo.get("punches", seed_pending["id"])["status"] == "자동승인"
    dir_in = ctx.repo.find("punches", {"uid": "u_me", "kind": "dirIn"})[0]
    assert dir_in["status"] == "자동승인"


def test_bad_samples_rejected(client, auth):
    h = auth("u_fm")
    assert client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": HQ[:2]}).status_code == 400
    assert client.post("/attendance/punch", headers=h, json={"kind": "zzz", "samples": HQ}).status_code == 400
    bad = [{"lat": 999, "lng": 0, "acc": 1}] * 3
    assert client.post("/attendance/punch", headers=h, json={"kind": "in", "samples": bad}).status_code == 400
