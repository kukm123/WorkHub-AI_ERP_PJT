"""
전자결재: 결재선 미리보기, 예산 결의 상신, 결재 문서함(내가 올린·내 차례·처리한), 문서 조회, 승인·반려, 회수.
구현 시점: Phase 5
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.services import approval_service as svc

router = APIRouter()


class Person(BaseModel):
    uid: str
    role: str                  # PM · PL 또는 직접 기재(20자 이내)
    rate: float | None = None  # 투입율 0.05~1 (없으면 역할 기본값: PM 0.5 · 구매 0.2 · 그 외 1)


class Purchase(BaseModel):
    item: str
    qty: int
    price: int                 # 원
    cat: str = "mat"


class RegIn(BaseModel):
    kind: str = ""          # PJT 구분(v4.56, 관리자가 정한 목록 중 하나)
    name: str
    client: str = ""
    budget: int | None = None   # 백만원. auto 이면 서버가 총액으로 다시 계산한다
    months: int
    start: str | None = None
    tpl: str = "SI"            # (예전) 정성형 프리셋. stage 가 있으면 무시
    stage: dict | None = None  # {"type":"qual","names":[...]} 또는 {"type":"quant","metric","target","unit"}
    split: dict[str, int] | None = None   # auto 이면 무시
    out_cost: int = 0          # 외주비(원). auto 일 때 직접 입력
    etc_cost: int = 0          # 기타비용(원). auto 일 때 직접 입력
    auto: bool = False         # 참이면 인건비·매입·외주·기타 + 제경비 12% 로 총액·배분을 산정
    people: list[Person]       # 기안자를 빼면 기안자가 PM
    purchases: list[Purchase] = []
    work_mode: str = "미지정"  # v5.7d 근무 형태: 상주·비상주·미지정(구분과 별도)
    work_site: str = ""       # 상주 근무지(고객사와 별도)
    remote_ok: bool | None = None   # 비상주 원격 가능 여부
    line: dict | None = None   # {"approvers":[uid…](순서대로 결재), "notify":[uid…](통보)}. 없으면 추천 결재선


class DecideIn(BaseModel):
    ok: bool
    note: str = ""


@router.get("/approvals")
def inbox(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.inbox(ctx, user)


@router.get("/approvals/line")
def line(ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.line_preview(ctx, user)


@router.post("/approvals/reg")
def submit_reg(b: RegIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.submit_reg(ctx, user, b.model_dump())


@router.get("/approvals/{did}")
def get_doc(did: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.get_doc(ctx, did, user)


@router.post("/approvals/{did}/decide")
def decide(did: str, b: DecideIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.decide(ctx, did, user, b.ok, b.note)


@router.post("/approvals/{did}/recall")
def recall(did: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return svc.recall(ctx, did, user)
