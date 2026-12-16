"""재고: 활성 직원이 조회·등록·입고·불출. 대시보드는 같은 원장을 관리자 화면에서 본다.
"""
from fastapi import APIRouter, Depends

from app.auth.roles import active_user, get_ctx
from app.services import stock_service

router = APIRouter()


@router.get("/stock")
def stock(ctx=Depends(get_ctx), _=Depends(active_user)):
    return stock_service.board(ctx)


@router.get("/stock/lookup")
def lookup(q: str = "", ctx=Depends(get_ctx), _=Depends(active_user)):
    return stock_service.lookup(ctx, q)


@router.post("/stock/items")
def create(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return stock_service.create(ctx, me, b)


@router.post("/stock/moves")
def move(b: dict, ctx=Depends(get_ctx), me=Depends(active_user)):
    return stock_service.move(ctx, me, b)
