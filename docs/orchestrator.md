# Factory orchestrator and shop-floor services

`python -m app.orchestrator` consumes order and machine events and agent results. It processes due work, escalates pending approvals, and dispatches live events. The Quality, Monitoring, and Maintenance workers run through their `python -m app.agents.<agent>` entry points. FastAPI discovers the REST routers automatically.

```mermaid
stateDiagram-v2
    [*] --> RECEIVED
    RECEIVED --> EXTRACTED
    EXTRACTED --> NEEDS_FIELD_CHECK: Emailed PO or flagged fields
    EXTRACTED --> DESIGNING: Clean manual upload
    NEEDS_FIELD_CHECK --> DESIGNING: Sales confirms fields
    DESIGNING --> VERIFIED: Manufacturing plan reviewed
    VERIFIED --> MATERIALS_WAITING: Draft purchases for shortages
    MATERIALS_WAITING --> VERIFIED: Recheck after receipt or a new arrival date
    MATERIALS_WAITING --> MATERIAL_CHECKED: Arrival date known, plan for it
    VERIFIED --> MATERIAL_CHECKED: Confirm holds
    MATERIAL_CHECKED --> PLANNED
    PLANNED --> WAITING_APPROVAL
    WAITING_APPROVAL --> RECHECKING: Approve or choose
    WAITING_APPROVAL --> WAITING_APPROVAL: Ask a question
    WAITING_APPROVAL --> REPLAN_NEEDED: Reject and replan
    WAITING_APPROVAL --> DECLINED: Release holds and plan, then draft decline
    WAITING_APPROVAL --> WAITING_CUSTOMER: Draft counter-offer and retain holds
    RECHECKING --> REPLAN_NEEDED: Hold or plan changed
    REPLAN_NEEDED --> MATERIAL_CHECKED: Release stale resources and check again
    REPLAN_NEEDED --> WAITING_APPROVAL: Machine replan options ready
    RECHECKING --> CONFIRMED: Confirm holds and lock plan
    CONFIRMED --> REPLY_DRAFTED: Draft customer reply
    REPLY_DRAFTED --> CUSTOMER_REPLIED: Sales approves and Gmail confirms send
    CUSTOMER_REPLIED --> IN_PRODUCTION: Positive machine output or completed slot
    IN_PRODUCTION --> COMPLETED: Every slot has its full count
```

## Workflow recovery and decisions

- A row lock on the order serializes decisions, result application, retries, and state changes for that order. The workflow persists the next action and attempt metadata before dispatch. On restart it recovers a logged task ID when necessary and retains the task deadline. Results must match the current attempt and the task they reply to.
- An unanswered or failed task is retried up to `TASK_MAX_ATTEMPTS`, then the workflow records `FAILED` and notifies managers and administrators. Agent actions must be idempotent because a timeout can occur after an agent has already performed its work. The audit log retains state changes and decisions. Live events are staged in the same transaction and delivered at least once.
- Each active approval accepts one decision. Questions leave the approval open. The manager's configured backup can decide once escalation has been sent. Rechecking collects changes from both Material and Planning. A follow-up pack displays those changes. A revised order waits for the previous order's release tasks. A machine outage requests new options for the orders Planning reports as affected.
- Dates used for approval reminders and escalation come from the effective business settings. After all locked slots have a full output count or are marked done, the planned material is taken out of stock and the order is completed (`orchestrator/finish.py`). The store can correct the amount afterwards. Quality checks and delivery happen outside the app. `FINAL_CHECK` and `READY_TO_DELIVER` were removed in migration 0021; an order still in one of them is completed on the next tick.

## API and reporting

- Chat uses seven read-only tools. What-if uses the contracted P2 REST endpoint in process. The service retains the latest 20 chat messages per user in memory and logs Claude usage through P1's client. Tool progress arrives as plain text before the final answer. The Claude call returns a complete answer, which is sent in chunks.
- WebSockets use `/ws?token=…` and emit a heartbeat every 20 seconds. Each connection subscribes separately. Store users get message metadata without payloads, free-text notes, or cost. A notification goes only to listed users. On reconnect, the live feed resumes with current events. Clients can retrieve missed state and activity from REST.
- Monitoring treats machine counts as cumulative for the current slot. It estimates delay from elapsed time and the fraction of planned quantity produced. A delay alert fires when the delay exceeds 30 minutes. Maintenance publishes a new event when a recorded window changes.
- Dashboard date windows follow `APP_TIMEZONE`. On-time delivery compares local completion day with the promised date, or the due date when no promise exists. PO-to-approval uses positive decisions on order approvals. Extraction accuracy reports the share of fields without a human correction. Utilisation divides recorded running time by elapsed calendar time in the selected period. Planned runtime uses the overlapping durations of locked and done slots. AI cost per order averages costs across orders with logged calls. Queue depth and dead letters come from RabbitMQ management when reachable.

## Verification

Run `python -m pytest tests/orchestrator` from `backend` with P1's PostgreSQL fixtures. The suite covers successful approval and drafting, field corrections, all rejection routes, rechecks, revisions, retries, restart recovery, reminders and escalation, duplicate results, machine replans, chat tool permissions, live event filtering, KPI calculations, QC gating, machine events, and delay detection. P2 results and Claude calls are faked. See [P3 integration requests](requests/p3.md) for shared dependencies and handoff details.

## Orders that wait for material

A short order with a known arrival date is planned right away. Work starts the day after the arrival
(`start_after`), and `attempts["material_incoming"]` keeps the date the plan used. Approve and counter-offer stay
closed until purchases sent for this order cover the whole shortage; other orders' purchases never count.
If the arrival date is unknown, the order stays in `MATERIALS_WAITING`.

`stock_watch.advance()` follows these orders:

- Before approval: a new arrival date, early arrival or lost stock makes a new plan.
- After approval: a delivery later than the booked start makes a new plan for approval. The old booking and promised
  date stay until a manager decides. A cancelled purchase gives one alert.
- Received material is held for the order in the same transaction as the receipt.

## Stock lost on a confirmed order

`stock_watch.advance()` runs every 30 seconds. When a confirmed order that has not started is short of material it
already had (a count, damage), the material agent drafts the purchase, the planning agent checks the finish date
(`estimate_finish`), and managers and the store get one `material_lost` alert with the numbers. The order keeps its state.
A purchase a person cancelled is not drafted again. A failure of this check never fails the order.
