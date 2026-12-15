"""v4.97 휴가 종류는 '연차'·'보상휴가'로 저장된다 — 브리핑·내 정보 라벨이 그 값을 그대로 읽는지."""
from app.services import briefing, my_info


def test_briefing_labels_use_stored_type_names():
    assert briefing._leave_line({"type": "연차", "hours": 8}, None)["label"] == "연차(종일)"
    assert briefing._leave_line({"type": "보상휴가", "hours": 8}, None)["label"] == "보상휴가(종일)"
    assert briefing._leave_line({"type": "보상휴가", "hours": 4, "half": "am"}, None)["label"] == "오전 보상휴가"
    assert briefing._leave_line({"type": "연차", "hours": 4, "half": "pm"}, None)["label"] == "오후 반차"


def test_my_info_maps_stored_type_names():
    assert my_info.LEAVE_NAME["연차"] == "연차" and my_info.LEAVE_NAME["보상휴가"] == "보상휴가"
