"""v5.8 계약서(표준 근로계약서·프리랜서 계약서)와 근태 기반 급여 계산.
- 쓰기(작성·수정·교부·종료·변경 계약·결근 확인·외부 인력 외근 기록)는 소유자·전사 관리자. 모두 confirm=true 일 때만 저장(아니면 확인 카드용 미리보기).
- 본인 확인(ack)은 교부받은 본인만. 조회: 전사 전체 · 조직 관리자 담당 조직(조회만) · 직원 본인(교부 뒤).
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.roles import active_user, admin_or_owner, get_ctx, manager
from app.services import contract_service as CS
from app.services import pay_service as PS

router = APIRouter()


class NewIn(BaseModel):
    kind: str
    uid: str | None = None
    ext: dict | None = None
    form: dict | None = None
    confirm: bool = False


class FormIn(BaseModel):
    form: dict | None = None
    confirm: bool = False


class ConfirmIn(BaseModel):
    confirm: bool = False


class EndIn(BaseModel):
    date: str | None = None
    reason: str = ""
    confirm: bool = False


class AbsIn(BaseModel):
    uid: str | None = None
    cid: str | None = None
    day: str
    decision: str | None = None
    memo: str = ""
    confirm: bool = False


class ExtIn(BaseModel):
    day: str
    t_in: str
    t_out: str
    brk: int = 0
    place: str = ""
    memo: str = ""
    confirm: bool = False


# ---------- 계약서 ----------
@router.get("/contracts")
def contracts(uid: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    return {"rows": CS.list_contracts(ctx, me, uid), "can_edit": CS.can_edit(me)}


@router.get("/contracts/prefill")
def prefill(kind: str, uid: str | None = None, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return {"form": CS.prefill(ctx, me, uid, kind)}


@router.get("/contracts/employer")
def employer(ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return {"employer": CS.employer(ctx)}


@router.post("/contracts")
def create(body: NewIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return CS.create(ctx, me, body.model_dump(), body.confirm)


@router.get("/contracts/{cid}")
def one(cid: str, ctx=Depends(get_ctx), me=Depends(active_user)):
    return CS.view(ctx, CS.get_contract(ctx, me, cid), me)


@router.put("/contracts/{cid}")
def update(cid: str, body: FormIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return CS.update(ctx, me, cid, body.model_dump(), body.confirm)


@router.post("/contracts/{cid}/delete")
def remove(cid: str, body: ConfirmIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return CS.remove_draft(ctx, me, cid, body.confirm)


@router.post("/contracts/{cid}/issue")
def issue(cid: str, body: ConfirmIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return CS.issue(ctx, me, cid, body.confirm)


@router.post("/contracts/{cid}/ack")
def ack(cid: str, body: ConfirmIn, ctx=Depends(get_ctx), me=Depends(active_user)):
    return CS.ack(ctx, me, cid, body.confirm)


@router.post("/contracts/{cid}/end")
def end(cid: str, body: EndIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return CS.end(ctx, me, cid, body.date, body.reason, body.confirm)


@router.post("/contracts/{cid}/amend")
def amend(cid: str, body: ConfirmIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return CS.amend(ctx, me, cid, body.confirm)


@router.get("/contracts/{cid}/ext-work")
def ext_work(cid: str, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return {"rows": PS.ext_list(ctx, me, cid)}


@router.post("/contracts/{cid}/ext-work")
def add_ext(cid: str, body: ExtIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return PS.add_ext_work(ctx, me, cid, body.model_dump(), body.confirm)


@router.post("/ext-work/{wid}/delete")
def del_ext(wid: str, body: ConfirmIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return PS.del_ext_work(ctx, me, wid, body.confirm)


@router.get("/me/contracts")
def my_contracts(ctx=Depends(get_ctx), me=Depends(active_user)):
    return {"rows": CS.mine(ctx, me), "ack_note": CS.CF.ACK_NOTE}


# ---------- 급여 계산(조회) ----------
@router.get("/pay")
def pay(unit: str = "month", date: str | None = None, uid: str | None = None, contract: str | None = None, ctx=Depends(get_ctx), me=Depends(active_user)):
    return PS.detail(ctx, me, unit, date, uid=uid, cid=contract)


@router.get("/pay/summary")
def pay_summary(date: str | None = None, uid: str | None = None, contract: str | None = None, ctx=Depends(get_ctx), me=Depends(active_user)):
    return PS.summary(ctx, me, uid=uid, cid=contract, day=date)


@router.get("/admin/pay/list")
def pay_list(unit: str = "month", date: str | None = None, ctx=Depends(get_ctx), me=Depends(manager)):
    return PS.admin_list(ctx, me, unit, date)


@router.post("/admin/pay/absence")
def absence(body: AbsIn, ctx=Depends(get_ctx), me=Depends(admin_or_owner)):
    return PS.decide_absence(ctx, me, body.model_dump(), body.confirm)
