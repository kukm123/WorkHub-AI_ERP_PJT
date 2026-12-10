"""
PJT 할일·발주: 생성, 상태·담당 변경, 말풍선→할일, 발주 승인(예산 차감)·반려·입고.
구현 시점: Phase 5
"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.auth.roles import active_user, get_ctx
from app.services import order_service, task_service

router = APIRouter()


class TaskIn(BaseModel):
    title: str
    asg: str | None = None
    due: str | None = None
    th: str = "main"


class TaskPatch(BaseModel):
    status: str | None = None
    asg: str | None = None
    set_asg: bool = False       # asg 를 비우는 것(미지정)과 '안 바꿈'을 구분


class OrderIn(BaseModel):
    item: str = ""
    qty: int | None = None
    price: int | None = None
    cat: str | None = None
    th: str = "main"
    plan: str | None = None      # 구매 계획 id(있으면 빈 값은 계획 값으로)


@router.post("/projects/{pid}/tasks")
def create_task(pid: str, b: TaskIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return task_service.create(ctx, pid, user, b.model_dump())


@router.post("/pjt-msgs/{mid}/task")
def msg_to_task(mid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return task_service.from_message(ctx, mid, user)


@router.patch("/tasks/{tid}")
def update_task(tid: str, b: TaskPatch, ctx=Depends(get_ctx), user=Depends(active_user)):
    f = {}
    if b.status is not None:
        f["status"] = b.status
    if b.set_asg or b.asg is not None:
        f["asg"] = b.asg
    with ctx.repo.atomic():
        return task_service.update(ctx, tid, user, f)


@router.post("/projects/{pid}/orders")
def create_order(pid: str, b: OrderIn, ctx=Depends(get_ctx), user=Depends(active_user)):
    with ctx.repo.atomic():
        return order_service.create(ctx, pid, user, b.model_dump())


@router.post("/orders/{oid}/approve")
def approve(oid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return order_service.approve(ctx, oid, user)


@router.post("/orders/{oid}/reject")
def reject(oid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return order_service.reject(ctx, oid, user)


@router.post("/orders/{oid}/receive")
def receive(oid: str, ctx=Depends(get_ctx), user=Depends(active_user)):
    return order_service.receive(ctx, oid, user)
