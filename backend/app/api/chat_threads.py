"""Authorized inbox, conversation history, and per-account read cursors."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import String, and_, case, cast, delete, func, or_, select

from app.api.action_proposals import can_review, describe_proposal
from app.api.po_chat_notifications import (
    ChatNotice, ChatWorkflowUpdate, linked_order, mark_notices_read, missing_notice_orders, notice_inbox, po_chat_activity,
)
from app.core.db import get_session
from app.core.permissions import has, require
from app.models import ActionProposal, ChatEntry, ChatReadState, ChatThread, Customer, Order, User
from app.orchestrator.chat_threads import (
    get_thread,
    mark_read,
    po_identity,
    po_thread,
    private_thread,
    record_po,
    thread_access,
    thread_changed,
)
from app.schemas.actions import ProposalOut

router = APIRouter(tags=["chat"])


class ThreadCreate(BaseModel):
    order_id: UUID | None = None


class ThreadRead(BaseModel):
    position: int = Field(ge=0)
    notification_ids: list[UUID] = Field(default_factory=list)


class ThreadOut(BaseModel):
    id: UUID
    kind: str
    title: str | None
    customer: str | None
    order_id: UUID | None = None
    order_number: str | None = None
    archived: bool = False
    updated_at: datetime
    last_message_at: datetime | None
    unread: bool


class RelatedThreadOut(BaseModel):
    thread_id: UUID
    message_id: UUID | None = None


class EntryOut(BaseModel):
    id: UUID
    kind: str
    position: int
    reply_position: int | None
    status: str
    created_at: datetime
    finished_at: datetime | None
    author_id: UUID | None
    author: str | None
    order_id: UUID | None
    content: str | None
    answer: str | None
    details: dict | None
    proposal: ProposalOut | None
    proposals: list[ProposalOut] = Field(default_factory=list)


class MessagePage(BaseModel):
    entries: list[EntryOut]
    before: int | None = None
    notices: list[ChatNotice] = Field(default_factory=list)
    updates: list[ChatWorkflowUpdate] = Field(default_factory=list)


def last_message_time(thread_id):
    reply_time = case((and_(ChatEntry.status == "complete", ChatEntry.answer.is_not(None)), ChatEntry.finished_at))
    return select(func.max(func.greatest(ChatEntry.created_at, reply_time))).where(ChatEntry.thread_id == thread_id)


def show_thread(thread, customer, read_position, last_message_at, order=None, notice_unread=False):
    return ThreadOut(
        id=thread.id, kind="po" if order or thread.owner_id is None else "private",
        title=(order.po_number or order.order_number) if order else thread.title,
        customer=customer, updated_at=thread.updated_at, last_message_at=last_message_at,
        order_id=order.id if order else None, order_number=order.order_number if order else None,
        archived=thread.owner_id is None and thread.order_id is None,
        unread=thread.last_position > read_position or notice_unread,
    )


@router.get("/chat/threads", response_model=list[ThreadOut])
async def list_threads(include_notices: bool = False, session=Depends(get_session), user=Depends(require("assistant.use"))):
    inbox = notice_inbox(user) if include_notices and has(user, "orders.view") else None
    if inbox is not None:
        missing = await missing_notice_orders(session, user, inbox)
        for order in missing:
            await open_order_thread(session, user, order)
        if missing:
            await session.commit()
    query = (
        select(ChatThread, Customer.name, Order, func.coalesce(ChatReadState.position, 0),
               last_message_time(ChatThread.id).scalar_subquery())
        .outerjoin(Customer, ChatThread.customer_id == Customer.id)
        .outerjoin(Order, or_(ChatThread.order_id == Order.id, ChatThread.private_key == cast(Order.id, String)))
        .outerjoin(ChatReadState, and_(ChatReadState.thread_id == ChatThread.id, ChatReadState.user_id == user.id))
        .where(thread_access(user), or_(ChatThread.owner_id.is_not(None), ChatThread.order_id.is_not(None), ChatThread.last_position > 0))
        .order_by(ChatThread.updated_at.desc(), ChatThread.id)
    )
    if inbox is None:
        return [show_thread(thread, customer, position, last_message_at, order)
                for thread, customer, order, position, last_message_at in await session.execute(query)]
    rows = (await session.execute(query.add_columns(inbox.c.latest, inbox.c.unread)
                                  .outerjoin(inbox, inbox.c.order_id == Order.id))).all()
    shared_orders = {thread.order_id for thread, *_ in rows if thread.order_id}
    results = []
    for thread, customer, order, position, last_message_at, latest, notice_unread in rows:
        include = order and (thread.order_id or order.id not in shared_orders)
        if include and latest and (not last_message_at or latest > last_message_at):
            last_message_at = latest
        results.append(show_thread(thread, customer, position, last_message_at, order,
                                   bool(include and notice_unread)))
    return results


@router.get("/chat/threads/related", response_model=RelatedThreadOut | None)
async def related_thread(
    order_id: UUID | None = None, proposal_id: UUID | None = None,
    session=Depends(get_session), user=Depends(require("assistant.use")),
):
    """Find existing history without opening or creating a conversation."""
    if proposal_id:
        entry = await session.scalar(
            select(ChatEntry)
            .join(ChatThread, ChatThread.id == ChatEntry.thread_id)
            .where(ChatEntry.proposal_id == proposal_id, thread_access(user))
            .order_by(ChatEntry.created_at, ChatEntry.id)
            .limit(1)
        )
        if entry:
            return RelatedThreadOut(thread_id=entry.thread_id, message_id=entry.id)
    if not order_id or not has(user, "orders.view"):
        return None
    order = await session.get(Order, order_id)
    if order is None:
        return None
    thread_id = await session.scalar(
        select(ChatThread.id).where(
            thread_access(user),
            or_(
                ChatThread.private_key == str(order.id),
                ChatThread.order_id == order.id,
            ),
        ).order_by(ChatThread.owner_id.is_(None).desc(), ChatThread.id).limit(1)
    )
    return RelatedThreadOut(thread_id=thread_id) if thread_id else None


async def open_order_thread(session, user, order):
    if has(user, "assistant.actions") and po_identity(order) and order.status not in {"NOT_PO", "NOT_A_PO"}:
        thread = await po_thread(session, order)
        return thread or await record_po(session, order)
    return await private_thread(session, user, order)


@router.post("/chat/threads", response_model=ThreadOut)
async def create_thread(body: ThreadCreate, session=Depends(get_session), user=Depends(require("assistant.use"))):
    if body.order_id and not has(user, "orders.view"):
        raise HTTPException(403, "Your department cannot see orders")
    order = await session.get(Order, body.order_id) if body.order_id else None
    if body.order_id and not order:
        raise HTTPException(404, "Order not found")
    thread = await open_order_thread(session, user, order) if order else await private_thread(session, user)
    customer = await session.get(Customer, thread.customer_id) if thread.customer_id else None
    position = await session.scalar(
        select(ChatReadState.position).where(ChatReadState.user_id == user.id, ChatReadState.thread_id == thread.id)
    )
    last_message_at = await session.scalar(last_message_time(thread.id)) if thread.last_position else None
    await session.commit()
    return show_thread(thread, customer.name if customer else None, position or 0, last_message_at, order)


async def delete_private_threads(session, user, identifier=None):
    query = select(ChatThread).where(
        ChatThread.owner_id == user.id, ChatThread.owner_role == user.role,
        or_(ChatThread.private_key.is_(None), ChatThread.private_key == "legacy"),
        ChatThread.order_id.is_(None),
    )
    if identifier is not None:
        query = query.where(ChatThread.id == identifier)
    threads = list(await session.scalars(query.order_by(ChatThread.id).with_for_update()))
    if identifier is not None and not threads:
        raise HTTPException(404, "Private conversation not found")
    ids = [thread.id for thread in threads]
    if not ids:
        return 0
    # The worker locks entries before the thread when committing an answer. Don't
    # wait for it here or remove a turn that could still generate a proposal.
    busy = await session.scalar(select(ChatEntry.id).where(
        ChatEntry.thread_id.in_(ids), ChatEntry.status.in_(("queued", "running"))
    ).limit(1))
    if busy:
        raise HTTPException(409, "Wait for Ping to finish, then delete the conversation.")
    for thread in threads:
        thread_changed(session, thread, deleted=True)
    # Entries, summaries and read cursors disappear. Independently approved business records stay.
    await session.execute(delete(ChatThread).where(ChatThread.id.in_(ids)))
    await session.commit()
    return len(ids)


@router.delete("/chat/threads/{thread_id}", status_code=204)
async def delete_thread(thread_id: UUID, session=Depends(get_session), user=Depends(require("assistant.use"))):
    await delete_private_threads(session, user, thread_id)
    return Response(status_code=204)


@router.delete("/chat/threads")
async def clear_history(confirm: bool = False, session=Depends(get_session), user=Depends(require("assistant.use"))):
    if not confirm:
        raise HTTPException(400, "Confirm clearing private conversations first.")
    return {"deleted": await delete_private_threads(session, user)}


@router.get("/chat/threads/{thread_id}/messages", response_model=MessagePage)
async def messages(
    thread_id: UUID, before: int | None = Query(default=None, ge=1),
    include_notices: bool = False,
    session=Depends(get_session), user=Depends(require("assistant.use")),
):
    thread = await get_thread(session, user, thread_id)
    if thread is None:
        raise HTTPException(404, "Conversation not found")
    query = (
        select(ChatEntry, User.name, ActionProposal)
        .outerjoin(User, User.id == ChatEntry.author_id)
        .outerjoin(ActionProposal, ActionProposal.id == ChatEntry.proposal_id)
        .where(ChatEntry.thread_id == thread_id)
        .order_by(ChatEntry.position.desc())
        .limit(41)
    )
    if before is not None:
        query = query.where(ChatEntry.position < before)
    rows = (await session.execute(query)).all()
    entries = []
    extra_ids: set[UUID] = set()
    for entry, _, _ in rows[:40]:
        for raw_pid in (entry.details or {}).get("proposal_ids") or []:
            try:
                extra_ids.add(UUID(str(raw_pid)))
            except ValueError:
                pass
    extra_map: dict[UUID, ActionProposal] = {}
    if extra_ids:
        for row in await session.scalars(select(ActionProposal).where(ActionProposal.id.in_(extra_ids))):
            extra_map[row.id] = row

    for entry, author, proposal in reversed(rows[:40]):
        can_see = bool(proposal and can_review(user, proposal.kind))
        primary_out = await describe_proposal(session, proposal) if proposal and can_see else None
        bundle_outs: list[ProposalOut] = []
        seen_pids: set[UUID] = set()
        if primary_out is not None:
            bundle_outs.append(primary_out)
            seen_pids.add(primary_out.id)
        for raw_pid in (entry.details or {}).get("proposal_ids") or []:
            try:
                pid = UUID(str(raw_pid))
            except ValueError:
                continue
            if pid in seen_pids:
                continue
            extra = extra_map.get(pid)
            if extra is not None and can_review(user, extra.kind):
                bundle_outs.append(await describe_proposal(session, extra))
                seen_pids.add(pid)
        entries.append(EntryOut(
            id=entry.id, kind=entry.kind, position=entry.position, reply_position=entry.reply_position,
            status=entry.status, created_at=entry.created_at, finished_at=entry.finished_at,
            author_id=entry.author_id, author=author,
            order_id=entry.order_id, content=entry.content, answer=entry.answer, details=entry.details,
            proposal=primary_out,
            proposals=bundle_outs,
        ))
    order = await linked_order(session, user, thread) if include_notices and before is None else None
    notices, updates = await po_chat_activity(session, user, order) if order else ([], [])
    return MessagePage(entries=entries, before=entries[0].position if len(rows) > 40 else None,
                       notices=notices, updates=updates)


@router.patch("/chat/threads/{thread_id}/read", status_code=204)
async def read(thread_id: UUID, body: ThreadRead, session=Depends(get_session), user=Depends(require("assistant.use"))):
    thread = await get_thread(session, user, thread_id)
    if thread is None:
        raise HTTPException(404, "Conversation not found")
    await mark_read(session, user.id, thread.id, min(body.position, thread.last_position))
    if body.notification_ids and (order := await linked_order(session, user, thread)):
        await mark_notices_read(session, user, order, body.notification_ids)
    await session.commit()
    return Response(status_code=204)
