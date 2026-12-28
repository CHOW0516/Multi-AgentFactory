"""One small question before each worker round: did anything change?

The worker looks for work every few seconds. Reading every active order each time costs a lot of
data transfer on a hosted database. PostgreSQL compares the orders itself and answers with one short
row; only orders that changed or are due are then read. A full round every five minutes covers work
that depends only on time, such as approval reminders, which are counted in hours.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from time import monotonic

from sqlalchemy import String, and_, case, cast, func, literal_column, or_, select

from app.core.db import session_scope
from app.models import (
    CLOSED_ORDER_STATES,
    RETIRED_STATES,
    Approval,
    AuditLog,
    BomLine,
    CustomerMessage,
    CustomerReply,
    Huddle,
    MachineEvent,
    Order,
    PlanOption,
    PurchaseRequest,
    ScheduleSlot,
    StockHold,
    StockMovement,
    WorkflowRun,
)

from .machine_replans import ENTITY as REPLANS
from .outbox import OUTBOX
from .workflow import watched_runs

FULL_ROUND_SECONDS = 300
PRODUCTION_WATCH = ("REPLY_DRAFTED", "CUSTOMER_REPLIED", "IN_PRODUCTION")


@dataclass
class Work:
    order_ids: list | None  # None: every active order
    replans: bool = True
    huddles: bool = True
    events: bool = True


def row_version(table):
    """PostgreSQL gives a row a new xmin on every write. Timestamps are not safe here: a slow
    transaction can commit a time older than the newest one already seen."""
    return cast(literal_column(f"{table}.xmin"), String)


def rows_version(model):
    return cast(func.sum(func.hashtextextended(cast(model.id, String) + row_version(model.__tablename__), 0)), String)


def order_versions(now):
    """(order_id, version, due) for every active order. The version changes when its work may have changed."""
    slots = (
        select(rows_version(ScheduleSlot))
        .where(ScheduleSlot.order_id == WorkflowRun.order_id).correlate(WorkflowRun).scalar_subquery()
    )
    counts = (
        select(cast(func.count(), String))
        .where(MachineEvent.order_id == WorkflowRun.order_id, MachineEvent.event_type == "count")
        .correlate(WorkflowRun).scalar_subquery()
    )
    stock = (
        select(cast(func.count(), String) + ":" + cast(func.coalesce(func.sum(StockMovement.quantity), 0), String))
        .scalar_subquery()
    )
    holds = select(rows_version(StockHold)).scalar_subquery()
    task = WorkflowRun.attempts["task"].as_string().is_not(None)
    timed_out = or_(WorkflowRun.next_timeout_at.is_(None), WorkflowRun.next_timeout_at <= now)
    due = or_(
        and_(task, or_(WorkflowRun.pending_message_id.is_(None), WorkflowRun.next_timeout_at <= now)),
        and_(~task, WorkflowRun.state.in_(("RECHECKING", "EXTRACTED", "DESIGNING", *RETIRED_STATES))),
        and_(~task, WorkflowRun.state == "MATERIALS_WAITING", timed_out),
    )
    version = func.hashtextextended(
        func.concat_ws(
            "|",
            row_version("workflow_runs"),
            row_version("orders"),
            case((WorkflowRun.state.in_(PRODUCTION_WATCH), func.concat_ws("|", slots, counts))),
            # Production may start only once its material is held, and other orders share that stock.
            case((WorkflowRun.state == "CUSTOMER_REPLIED", func.concat_ws("|", stock, holds))),
        ),
        0,
    )
    return (
        select(WorkflowRun.order_id.label("order_id"), version.label("version"), due.label("due"))
        .join(Order, Order.id == WorkflowRun.order_id)
        .where(watched_runs(now))
    )


class QuickCheck:
    def __init__(self):
        self.answer = None
        self.versions = {}
        self.last_full_round = None
        self.waiting = None

    async def look(self, now):
        """What this round must do. Call finished() after the orders were handled without an error."""
        versions = order_versions(now).subquery()
        question = select(
            func.sum(func.hashtextextended(
                cast(versions.c.order_id, String) + cast(versions.c.version, String), 0)).cast(String),
            func.coalesce(func.bool_or(versions.c.due), False),
            select(AuditLog.id).where(AuditLog.entity == REPLANS, AuditLog.action.in_(("pending", "applying"))).exists(),
            select(Huddle.id).where(Huddle.status.in_(("new", "gathering"))).exists(),
            select(AuditLog.id).where(AuditLog.entity == OUTBOX).exists(),
        )
        full_round = self.last_full_round is None or monotonic() - self.last_full_round >= FULL_ROUND_SECONDS
        async with session_scope() as session:
            answer, due, replans, huddles, events = (await session.execute(question)).one()
            if not full_round and not due and answer == self.answer:
                self.waiting = None
                return Work([], replans, huddles, events)
            rows = (await session.execute(order_versions(now))).all()
        # Saved from before the orders are read, so a change made meanwhile is seen next round.
        self.waiting = (answer, {row.order_id: row.version for row in rows}, full_round)
        order_ids = None if full_round else [
            row.order_id for row in rows if row.due or self.versions.get(row.order_id) != row.version
        ]
        return Work(order_ids, replans, huddles, events)

    def finished(self):
        if self.waiting is None:
            return
        self.answer, self.versions, full_round = self.waiting
        self.waiting = None
        if full_round:
            self.last_full_round = monotonic()


class OnlyAfterChange:
    """Run a background check over all open orders only when their data changed, or every five minutes."""

    WATCHED = (Order, WorkflowRun, Approval, PlanOption, ScheduleSlot, StockHold, PurchaseRequest, BomLine,
               CustomerReply, CustomerMessage)

    def __init__(self, operation, *, name, at_most_every=0, waiting_for=None):
        self.operation = operation
        self.at_most_every = at_most_every
        self.waiting_for = waiting_for  # an order also counts as changed once it has not moved for this long
        self.answer = None
        self.last_run = None
        self.__name__ = name

    async def __call__(self):
        since = None if self.last_run is None else monotonic() - self.last_run
        if since is not None and since < self.at_most_every:
            return
        parts = [select(rows_version(model)).scalar_subquery() for model in self.WATCHED]
        parts.append(select(func.count()).select_from(StockMovement).scalar_subquery())
        if self.waiting_for is not None:
            parts.append(select(func.count()).select_from(Order).where(
                Order.status.not_in(CLOSED_ORDER_STATES), Order.updated_at <= datetime.now(UTC) - self.waiting_for,
            ).scalar_subquery())
        async with session_scope() as session:
            # concat() and not concat_ws(): an empty table must not shift the others.
            answer = await session.scalar(select(cast(func.hashtextextended(
                func.concat(*[part for value in parts for part in (value, "|")]), 0), String)))
        if since is not None and since < FULL_ROUND_SECONDS and answer == self.answer:
            return
        await self.operation()
        self.answer, self.last_run = answer, monotonic()
