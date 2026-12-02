"""Order progress, derived from workflow and business facts; never persisted as another workflow."""

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select, func
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import aliased

from app.core.config import settings
from app.models import (AgentMessage, Approval, AuditLog, CustomerMessage, CustomerReply, MachineEvent,
                        Order, PlanOption, ScheduleSlot, StockHold, StockMovement, WorkflowRun)
from app.schemas.api import BlockerOut, MaterialStatusOut, OrderProgress, StageOut, StageSummary, TaskOut
from .read_models import material_statuses

STAGES = ('po_review', 'materials', 'schedule', 'simulation', 'production')
AGENTS = ('order', 'material', 'planning', 'simulator', 'plc')
LABELS = dict(zip(STAGES, ('PO review', 'Materials', 'Schedule', 'Simulation', 'Production'), strict=True))
STATE_STAGE = {
    'RECEIVED': 'po_review', 'EXTRACTED': 'po_review', 'SENDER_REVIEW': 'po_review',
    'NEEDS_FIELD_CHECK': 'po_review', 'VERIFIED': 'materials', 'MATERIAL_CHECKED': 'schedule',
    'PLANNED': 'schedule', 'WAITING_APPROVAL': 'schedule', 'WAITING_CUSTOMER': 'schedule',
    'RECHECKING': 'materials', 'REPLAN_NEEDED': 'schedule', 'CONFIRMED': 'schedule',
    'REPLY_DRAFTED': 'schedule', 'CUSTOMER_REPLIED': 'production', 'IN_PRODUCTION': 'production',
    'COMPLETED': 'production',
}
TASK_STAGES = {
    'extract_document': 'po_review', 'check_and_hold': 'materials', 'recheck_holds': 'materials',
    'confirm_holds': 'materials', 'release_holds': 'materials', 'create_purchase_requests': 'materials',
    'plan_order': 'schedule', 'recheck_plan': 'schedule', 'lock_plan': 'schedule', 'release_plan': 'schedule',
    'draft_customer_reply': 'schedule', 'close_order': 'production',
}
TASK_LABELS = {
    'extract_document': 'Reading the purchase order', 'check_and_hold': 'Checking and reserving material',
    'recheck_holds': 'Rechecking material holds', 'confirm_holds': 'Confirming material holds',
    'release_holds': 'Releasing material holds', 'create_purchase_requests': 'Preparing purchase requests',
    'plan_order': 'Calculating schedule options', 'recheck_plan': 'Rechecking the approved schedule',
    'lock_plan': 'Locking the approved schedule', 'release_plan': 'Releasing the old schedule',
    'draft_customer_reply': 'Drafting the customer reply', 'close_order': 'Finalizing production',
}
OUTCOMES = {'COMPLETED': 'completed', 'CANCELLED': 'cancelled', 'REJECTED': 'rejected',
            'DECLINED': 'declined', 'FAILED': 'failed'}


def stage_for(*, state=None, action=None, agent=None):
    return TASK_STAGES.get(action) or STATE_STAGE.get(state) or {
        'order': 'po_review', 'material': 'materials', 'planning': 'schedule',
        'monitoring': 'production', 'plc': 'production',
    }.get(agent)


@dataclass
class OrderFacts:
    order: Order
    material: MaterialStatusOut
    run: WorkflowRun | None = None
    approval: Approval | None = None
    options: list = field(default_factory=list)
    slots: list = field(default_factory=list)
    audits: list = field(default_factory=list)
    check: dict = field(default_factory=dict)
    checked_at: datetime | None = None
    changes: dict = field(default_factory=dict)
    holds: list = field(default_factory=list)
    replies: list = field(default_factory=list)
    message: CustomerMessage | None = None

    @property
    def meta(self):
        return self.run.attempts or {} if self.run else {}

    @property
    def restored(self):
        original = {str(item['material_id']) for item in self.check.get('shortages', [])}
        return [need for need in self.material.needs if str(need.material_id) in original and not need.short
                and self.checked_at and self.changes.get(need.material_id)
                and self.changes[need.material_id] > self.checked_at]


async def load_facts(session, orders, now=None):
    """Fixed query count per page. Correlated count windows are evaluated by PostgreSQL, not Python IO."""
    now = now or datetime.now(UTC)
    ids = [order.id for order in orders]
    if not ids:
        return {}
    materials = await material_statuses(session, ids, now)
    facts = {order.id: OrderFacts(order=order, material=materials[order.id]) for order in orders}
    for run in await session.scalars(select(WorkflowRun).where(WorkflowRun.order_id.in_(ids))):
        facts[run.order_id].run = run
    for approval in await session.scalars(select(Approval).where(Approval.order_id.in_(ids), Approval.status == 'waiting')
                                         .order_by(Approval.created_at, Approval.id)):
        fact = facts[approval.order_id]
        current = fact.meta.get('approval_id')
        if not current or current == str(approval.id):
            fact.approval = approval
    for option in await session.scalars(select(PlanOption).where(PlanOption.order_id.in_(ids),
                                        PlanOption.status != 'discarded').order_by(PlanOption.created_at, PlanOption.id)):
        fact = facts[option.order_id]
        if not fact.meta.get('option_ids') or str(option.id) in fact.meta['option_ids']:
            fact.options.append(option)
    next_slot = aliased(ScheduleSlot)
    boundary = (select(func.min(next_slot.start_at)).where(next_slot.machine_id == ScheduleSlot.machine_id,
        next_slot.start_at > ScheduleSlot.start_at, next_slot.status.in_(('locked', 'done')))
        .correlate(ScheduleSlot).scalar_subquery())
    count = (select(MachineEvent.value).where(MachineEvent.machine_id == ScheduleSlot.machine_id,
        MachineEvent.order_id == ScheduleSlot.order_id, MachineEvent.event_type == 'count',
        MachineEvent.happened_at >= ScheduleSlot.start_at,
        (boundary.is_(None) | (MachineEvent.happened_at < boundary)))
        .order_by(MachineEvent.happened_at.desc(), MachineEvent.id.desc()).limit(1)
        .correlate(ScheduleSlot).scalar_subquery())
    for slot, reported in await session.execute(select(ScheduleSlot, count).where(ScheduleSlot.order_id.in_(ids),
                                                ScheduleSlot.status.in_(('locked', 'done'))).order_by(ScheduleSlot.start_at)):
        facts[slot.order_id].slots.append((slot, int(reported) if reported is not None else None))
    by_entity = {str(key): value for key, value in facts.items()}
    for audit in await session.scalars(select(AuditLog).where(AuditLog.entity.in_(('order', 'orders')),
                AuditLog.entity_id.in_(by_entity)).order_by(AuditLog.created_at, AuditLog.id)):
        fact = by_entity[audit.entity_id]
        fact.audits.append(audit)
        if audit.agent == 'material' and audit.action == 'check_and_hold' and (audit.after or {}).get('result'):
            fact.check, fact.checked_at = audit.after['result'], audit.created_at
    for message in await session.scalars(select(AgentMessage).where(AgentMessage.order_id.in_(ids),
                AgentMessage.action == 'check_and_hold', AgentMessage.message_type == 'result',
                AgentMessage.status.in_(('ok', 'partial'))).ext(distinct_on(AgentMessage.order_id))
                .order_by(AgentMessage.order_id, AgentMessage.sent_at.desc())):
        fact = facts[message.order_id]
        if fact.checked_at is None or message.sent_at > fact.checked_at:
            fact.check, fact.checked_at = message.payload, message.sent_at
    material_ids = {need.material_id for value in facts.values() for need in value.material.needs}
    changes = dict((await session.execute(select(StockMovement.material_id, func.max(StockMovement.created_at))
        .where(StockMovement.material_id.in_(material_ids), StockMovement.quantity > 0)
        .group_by(StockMovement.material_id))).all())
    for fact in facts.values():
        fact.changes = changes
    for hold in await session.scalars(select(StockHold).where(StockHold.order_id.in_(ids))):
        facts[hold.order_id].holds.append(hold)
    for reply in await session.scalars(select(CustomerReply).where(CustomerReply.order_id.in_(ids), CustomerReply.status == 'open')):
        facts[reply.order_id].replies.append(reply)
    for message in await session.scalars(select(CustomerMessage).where(CustomerMessage.order_id.in_(ids))
                                         .order_by(CustomerMessage.created_at, CustomerMessage.id)):
        facts[message.order_id].message = message
    return facts


def project(fact, now=None):
    now = now or datetime.now(UTC)
    order, run, meta = fact.order, fact.run, fact.meta
    task = meta.get('task')
    failed = meta.get('failed_task') or {}
    outcome = OUTCOMES.get(order.status)
    current = (stage_for(action=failed.get('action'), state=meta.get('failed_from')) if outcome == 'failed'
               else stage_for(action=task.get('action'), agent=task.get('agent')) if task
               else STATE_STAGE.get(order.status))
    if outcome and outcome != 'failed':
        current = None
    current = current or ('po_review' if outcome == 'failed' else None)
    stages = {key: StageOut(key=key, agent=agent, state='pending', summary='Not started', visits=0, updated_at=None)
              for key, agent in zip(STAGES, AGENTS, strict=True)}
    stages['simulation'].state, stages['simulation'].summary = 'not_required', 'Optional · not run'
    history = [entry for entry in fact.audits if entry.action == 'state_changed']
    previous_stage = None
    for entry in history:
        for state in ((entry.before or {}).get('state'), (entry.after or {}).get('state')):
            key = STATE_STAGE.get(state)
            if key:
                if key != previous_stage:
                    stages[key].visits += 1
                stages[key].updated_at = entry.created_at
                stages[key].state, stages[key].summary = 'done', 'Completed'
                previous_stage = key
    reached = (STAGES.index(current) if current else 4 if outcome == 'completed' else -1)
    if meta.get('selected_option') and current == 'materials':
        reached = max(reached, 2)
    for index, key in enumerate(STAGES):
        if key == 'simulation':
            continue
        if index < reached or outcome == 'completed':
            stages[key].state, stages[key].summary = 'done', 'Completed'
            stages[key].visits = max(stages[key].visits, 1)
        if key == current:
            stages[key].state, stages[key].summary = 'active', LABELS[key]
            stages[key].visits = max(stages[key].visits, 1)
            stages[key].updated_at = stages[key].updated_at or order.updated_at
    blockers = []

    def block(code, key, message, owner='person', evidence=None, state='blocked'):
        blockers.append(BlockerOut(code=code, stage=key, message=message, owner=owner, evidence=evidence or {}))
        stages[key].state, stages[key].summary = state, message

    active = outcome is None
    if active:
        for need in fact.material.needs:
            if need.short:
                block('material_shortage', 'materials', f'{need.material_code}: short {need.short.normalize():f} {need.unit}.',
                      evidence={'material': need.material_code, 'short': str(need.short), 'unit': need.unit})
                if need.arrives is None:
                    block('material_arrival_unknown', 'materials', f'{need.material_code}: arrival date unknown.')
            elif need.held < need.needed:
                block('reservation_incomplete', 'materials', f'{need.material_code}: stock is sufficient but not fully reserved.',
                      owner='system', evidence={'needed': str(need.needed), 'held': str(need.held)})
        active_ids = {str(hold.id) for hold in fact.holds if hold.hold_type == 'firm' or hold.expires_at and hold.expires_at > now}
        if set(map(str, fact.check.get('hold_ids', []))) - active_ids:
            block('hold_expired', 'materials', 'Material holds expired or were released.', 'system')
        if fact.restored:
            block('stock_restored_plan_outdated', 'materials', 'Stock was restored after this plan was made. Re-plan to use it.',
                  evidence={'materials': [need.material_code for need in fact.restored]})
        if order.status == 'SENDER_REVIEW':
            block('sender_review', 'po_review', 'Check the sender before reading this PO.', state='waiting')
        elif order.status == 'NEEDS_FIELD_CHECK':
            block('fields_need_review', 'po_review', 'Check and confirm the extracted fields.', state='waiting')
        if fact.approval and not task:
            if not fact.options:
                block('no_plan_options', 'schedule', 'This approval has no plan options, so it cannot be approved.',
                      evidence={'approval_id': str(fact.approval.id)})
            else:
                block('plan_review_waiting', 'schedule', 'A plan needs a decision.',
                      evidence={'approval_id': str(fact.approval.id), 'options': len(fact.options)}, state='waiting')
            if fact.restored:
                stages['schedule'].state = 'blocked'
        if order.status == 'REPLAN_NEEDED':
            block('replanning', current or 'schedule', 'Replanning with current material and schedule facts.', 'system', state='active')
        if order.status == 'WAITING_CUSTOMER':
            block('customer_answer_waiting', 'schedule', 'Waiting for the customer answer.', state='waiting')
        if fact.replies:
            block('customer_reply_needs_review', 'schedule', 'A customer reply needs review.', state='waiting')
        if fact.message and fact.message.status == 'draft':
            block('reply_draft_unsent', 'schedule', 'The customer reply is drafted and not marked sent.', state='waiting')
    consistent = not (run and run.state != order.status) and not (
        order.status == 'RECHECKING' and not task and (not run or not run.pending_message_id or not run.next_timeout_at))
    if not consistent:
        block('workflow_inconsistent', current or 'schedule', 'Workflow records need recovery.', 'system')
    if outcome == 'failed':
        block('workflow_failed', current, run.last_error or 'The workflow failed.', 'system',
              evidence={'failed_task': failed.get('action')}, state='failed')
    task_out = None
    if task and not outcome:
        deadline = run.next_timeout_at
        overdue = bool(deadline and deadline <= now)
        task_out = TaskOut(agent=task['agent'], action=task['action'], label=TASK_LABELS.get(task['action'], task['action']),
                           attempt=task.get('attempt', 1), max_attempts=settings.task_max_attempts,
                           deadline=deadline, overdue=overdue)
        block('worker_timeout' if overdue else 'background_processing', current,
              f'{task_out.label}. ' + ('Waiting for a worker retry.' if overdue else 'Background processing; no decision is needed.'),
              'system', state='blocked' if overdue else 'active')
    production = [(slot, count) for slot, count in fact.slots if slot.status == 'done' or count is not None]
    if production and not outcome:
        stages['production'].state = 'done' if all(slot.status == 'done' or count is not None and count >= slot.quantity
                                                   for slot, count in fact.slots) else 'active'
        stages['production'].summary = '; '.join(f'Step {slot.routing_step}: {count if count is not None else slot.quantity} / {slot.quantity}'
                                                 for slot, count in production)
        stages['production'].visits = max(stages['production'].visits, 1)
    if order.status == 'IN_PRODUCTION' and not production:
        stages['production'].summary = 'In production · no counts recorded'
    return OrderProgress(current_stage=current, outcome=outcome, stages=list(stages.values()), task=task_out,
                         blockers=blockers, actions=[], history_available=bool(history), consistent=consistent, data_as_of=now)


def summarize(progress):
    stage = next((item for item in progress.stages if item.key == progress.current_stage), None)
    return StageSummary(current_stage=progress.current_stage, state=stage.state if stage else 'done' if progress.outcome else 'pending',
                        label=stage.summary if stage else progress.outcome or 'History unavailable',
                        blocker=progress.blockers[0].message if progress.blockers else None)


async def order_progress(session, orders, user=None, now=None):
    now = now or datetime.now(UTC)
    facts = await load_facts(session, orders, now)
    return {identifier: project(fact, now) for identifier, fact in facts.items()}
