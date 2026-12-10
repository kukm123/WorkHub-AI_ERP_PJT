"""주소·장소 검색(사업장·거래처 지도 선택용, 관리자). 서버가 지오코딩 서비스를 대신 호출한다.
구현 시점: Phase 2
"""
from fastapi import APIRouter, Depends

from app.auth.roles import admin_or_owner, get_ctx
from app.services import geo_service

router = APIRouter(prefix="/geo")


@router.get("/search")
def search(q: str = "", ctx=Depends(get_ctx), _=Depends(admin_or_owner)):
    return geo_service.search(ctx, q)
