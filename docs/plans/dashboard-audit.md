# Dashboard Audit (Phase 1)

Audit of `/dashboards` (`desktop/src/pages/dashboards/DashboardsPage.tsx`, `NeedsAttention.tsx`, `ChartCard.tsx`) against real backend endpoints and queries (`backend/app/api/dashboard.py`, `attention.py`, `orders.py`, `approvals.py`, `action_proposals.py`, `machine_ops.py`, `materials.py`, `planning.py`). Document only — no dashboard code changes in phase 1.

Current page access: `roles: ["manager", "planner"]` (plus `admin`), future capability `dashboards.view` (per CONTRACT §3).

---

## 1. Current Widgets Audit

### A. Operational Triage

| Widget | Purpose | Audience | Data source (endpoint & backend query) | Freshness | Recommendation |
|---|---|---|---|---|---|
| **Needs attention** (`NeedsAttention.tsx`) | Actionable triage list of issues requiring human intervention today (machines down/maintenance, orders at risk, waiting approvals, material shortages, person-needed states, customer replies/silence, energy idle/abnormal alerts). | Manager, Planner | `GET /attention` (`backend/app/api/attention.py` → `orchestrator/attention.py:attention_items`). Pure DB queries across `machines`, `orders`, `schedule_slots`, `approvals`, `agent_messages`, `customer_replies`, and `energy_alerts` (no LLM calls). | Polled every 60 s (`refetchInterval: 60_000`) + invalidated on `factory_action_applied` live event (not currently invalidated on `order_state_changed`, `approval_created`, or `machine_status_changed` — gap to close in phase 2). | **Retain & expand.** Core high-signal operational widget; add live invalidation on `order_state_changed`, `approval_created`, and `machine_status_changed`, and surface pending chat proposals / incoming client requests (see §2). |

### B. KPI Summary Strip (`GET /dashboard/kpis?from=...&to=...`)

Backend: `backend/app/api/dashboard.py:kpi_tiles`. Freshness: fetched on mount and date-range change; invalidated on `order_state_changed`, `approval_created`, `machine_status_changed` via `LiveRefresh` (no periodic poll).Note: backend currently returns `trend: null` for every KPI (`dashboard.py:182`), whereas mock data populates trends.

| KPI key | Label | Purpose | Audience | Backend query | Freshness | Recommendation |
|---|---|---|---|---|---|---|
| `on_time_rate` | On-time delivery (`%`) | Share of orders completed in date range finished on or before `promised_date ?? due_date`. | Manager, Planner | `Order.completed_at` in range vs `promised_date`/`due_date`. | Event-invalidated + range change. | **Retain** (primary). Show sample size (`n` orders) so 0 completed orders does not read as 0% failure. |
| `pending_approvals` | Waiting approvals | Live count of `approvals.status = 'waiting'`. | Manager | `COUNT(Approval)` where `status = 'waiting'` (ignores date range). | Event-invalidated (`approval_created`, `order_state_changed`). | **Retain** (primary). Make clickable to `/approvals` and include pending `ActionProposal` count for managers. |
| `utilisation_today` | Utilisation today (`%`) | Mean machine utilisation across all machines from local midnight to `now`. | Manager, Planner | `machine_ops.utilisation()` over `MachineEvent` / `ScheduleSlot`. | Event-invalidated (`machine_status_changed`); drifts over time without periodic poll. | **Retain** (primary). Add 60 s poll or timestamp so users know how fresh the percentage is. |
| `open_shortages` | Materials short | Distinct `material_id` count with shortages in latest `check_and_hold` result for open orders. | Manager, Planner, Store | `DISTINCT ON (order_id)` over `AgentMessage` (`action='check_and_hold'`) joined to open `Order`s. | Event-invalidated (`order_state_changed`); misses `factory_action_applied` stock count changes. | **Retain** (primary). Link to `/materials` and invalidate on `factory_action_applied`. |
| `po_to_approval` | PO to approval (average, `h`) | Mean elapsed hours from `Order.created_at` to `Approval.decided_at` for approved new orders. | Manager | `Approval` joined to `Order` (`approval_type='order'`, `decision IN ('approve','choose_option')`). | Range change + event-invalidated. | **Retain** (secondary / disclosure). |
| `oldest_waiting` | Oldest waiting (`h`) | Age in hours of the oldest `waiting` approval. | Manager | `MIN(Approval.created_at)` where `status = 'waiting'`. | Event-invalidated; ages without poll. | **Retain** (secondary) or fold as subtitle on `pending_approvals` tile. |
| `utilisation_week` | Utilisation this week (`%`) | Mean machine utilisation since Monday local midnight. | Manager, Planner | `machine_ops.utilisation()` over week-to-date. | Event-invalidated. | **Retain** (secondary). |
| `open_purchase_requests` | Open purchase requests | Count of `PurchaseRequest` in `draft` or `sent`. | Manager, Planner, Store | `COUNT(PurchaseRequest)` where `status IN ('draft','sent')`. | Event-invalidated (`order_state_changed`). | **Retain** (secondary). |
| `extraction_accuracy` | Fields right first time (`%`) | Share of `ExtractedField` rows in range with `corrected_by IS NULL`. | Admin, Manager | `ExtractedField` in range. | Range change. | **Retain** (secondary / diagnostic). |
| `failed_workflows` | Failed workflows | Count of `WorkflowRun` currently in `state = 'FAILED'` updated in range. | Admin, Manager | `WorkflowRun.state == 'FAILED'`. | Range change + event-invalidated. | **Retain** (secondary / diagnostic). |
| `llm_cost_per_order` | AI cost per order (`USD`) | `SUM(LlmCall.cost_usd) / COUNT(DISTINCT order_id)` in range (hidden from `store`). | Admin, Manager | `LlmCall` in range. | Range change. | **Retain** (secondary / admin-manager only; gate behind `prices.view` / `settings.manage`). |

### C. Charts (`GET /dashboard/charts/{name}?from=...&to=...`)

All charts share `ChartCard.tsx` (bar or line via Recharts + accessible table toggle). Freshness: fetched on mount / date-range change, invalidated on `order_state_changed`, `approval_created`, `machine_status_changed` via `LiveRefresh` (no periodic poll).

| Chart name | Section | Purpose | Audience | Backend query | Freshness | Recommendation |
|---|---|---|---|---|---|---|
| `on_time_delivery` | Production & delivery | Weekly on-time completion percentage. | Manager, Planner | `completed()` grouped weekly by `completed_at`. | Range change + `order_state_changed`. | **Retain.** |
| `po_to_approval_hours` | Production & delivery | Weekly mean hours from PO creation to approval decision. | Manager | `decision_times()` grouped weekly. | Range change + `approval_created`. | **Retain.** |
| `machine_utilisation` | Production & delivery | Per-machine utilisation comparing Selected period, Today, and Week to date. | Manager, Planner | `machines_chart()` → `utilisation()` per machine. | Range change + `machine_status_changed`. | **Retain.** High value; pairs well with bottleneck & machine availability widgets. |
| `energy_daily` | Energy | Daily `Peak kWh`, `Off-peak kWh`, and `With no job running` kWh. | Manager, Planner | `agents/monitoring/energy.py:daily_energy()`. | Range change + `machine_status_changed`. | **Retain.** |
| `energy_cost_daily` | Energy | Daily electricity cost in factory currency (403 for `store`). | Manager, Admin | `daily_energy()` cost total. | Range change + `machine_status_changed`. | **Retain** (gate on `prices.view` so non-cost viewers don't get a 403 error card). |
| `extraction_accuracy` | Quality & workflow diagnostics (collapsed) | Weekly percentage of PO extracted fields accepted without human edit. | Admin, Manager | `corrections()` grouped weekly. | Range change. | **Retain** inside collapsed diagnostics; rename section heading from **"Quality & workflow diagnostics"** to **"Workflow & AI diagnostics"** (QC department is removed per CONTRACT §1). |
| `planned_vs_actual` | Quality & workflow diagnostics (collapsed) | Per-machine planned locked/done slot hours vs actual running hours in range. | Planner, Manager | `ScheduleSlot` durations vs `utilisation() * elapsed`. | Range change + `machine_status_changed`. | **Retain** (consider promoting to Production & delivery when investigating schedule adherence). |
| `llm_cost_daily` | Quality & workflow diagnostics (collapsed) | Daily total LLM spend in USD (403 for `store`). | Admin, Manager | `LlmCall.cost_usd` grouped daily. | Range change. | **Retain** (admin/cost-authorised viewers only; gate behind `prices.view` or `settings.manage`). |
| `failed_workflows` | Quality & workflow diagnostics (collapsed) | Daily count of `AuditLog` entries where `state_changed` transitioned to `FAILED`. | Admin, Manager | `AuditLog` (`action='state_changed'`, `after->>'state' = 'FAILED'`). | Range change. | **Retain** (diagnostic). Note: label says "Failed workflows and dead letters" but query only counts `FAILED` state transitions, not dead-letter queue rows — align title or add dead-letter count. |

### Unused Backend Chart Endpoints (Not Currently Rendered)
`backend/app/api/dashboard.py` also implements `llm_cost_per_order` and single-point snapshots for `pending_approvals`, `oldest_waiting`, `open_shortages`, and `open_purchase_requests`. No UI card renders them; keep KPI tiles for those point-in-time counts rather than single-bar charts.

---

## 2. Candidate Additions (Backed by Real Data Only)

Every candidate below maps strictly to existing tables and API endpoints (or lightweight read-only projections of existing tables — no synthetic metrics).

### 1. Orders Needing Attention (Grouped Action Queue)
- **What it shows**: Count & top list of orders currently blocked on a human step (`NEEDS_FIELD_CHECK`, `SENDER_REVIEW`, `FAILED`, `REPLY_DRAFTED`, `WAITING_CUSTOMER` with open reply or >2 days silent), with one-click deep links to `/orders/:id`.
- **Real data source**: `GET /attention` (`kind IN ('person_needed','customer_replied','customer_silent')`) or `GET /orders` filtered by status (`Order.status` in `backend/app/api/orders.py`).
- **Permission**: `orders.view` (with action buttons gated by `orders.review` / `orders.manage` / `email.send`).
- **States**:
  - *Loading*: `LoadingSkeleton` (3 rows) inside `QueryState`.
  - *Empty*: `"All orders are moving — no manual steps waiting."`
  - *Error*: `ErrorState` with Retry button (non-blocking for rest of dashboard).
  - *Stale*: Banner or timestamp chip when WebSocket status (`useLiveConnectionStatus()`) is `disconnected`/`stale` or data older than 2 min.

### 2. Delivery Risk Watchlist
- **What it shows**: Open orders whose `late_risk` is true, overdue (`promised_date ?? due_date < today`), or whose last locked `ScheduleSlot.end_at` finishes after `promised_date ?? due_date`, ordered by urgency (days late / days remaining) with promised vs planned finish date.
- **Real data source**: `GET /attention` (`kind = 'order_at_risk'`) supplemented by `GET /orders` (`OrderSummary.late_risk`, `due_date`, `promised_date`, `status`).
- **Permission**: `orders.view` + `dashboards.view`.
- **States**:
  - *Loading*: `LoadingSkeleton` rows.
  - *Empty*: `"No open orders are currently projected late."`
  - *Error*: `ErrorState` with Retry.
  - *Stale*: Show `"Last checked …"` + stale indicator if live connection is `disconnected`/`stale` or after `schedule` mutations fail to refresh.

### 3. Machine Availability & Telemetry Health Snapshot
- **What it shows**: Compact status breakdown across all machines (`running`, `idle`, `setup`, `down`, `maintenance`) with immediate callouts for any `down`/`maintenance` machine and active job, plus per-machine telemetry health (`live` | `stale` | `disconnected` | `none`) once CONTRACT §5 lands on `GET /floor`.
- **Real data source**: `GET /floor` (`backend/app/api/machine_ops.py:floor` returning `FloorMachine[]`: `code`, `status`, `current_order_number`, `part_count`, `utilisation_today`, plus upcoming `telemetry` object from `machine_telemetry_health` per CONTRACT §5).
- **Permission**: `floor.view` (plus `dashboards.view`).
- **States**:
  - *Loading*: Skeleton pills + 4-row table placeholder.
  - *Empty*: `"No machines configured yet."` (link to Settings / Floor editor if `layout.edit`).
  - *Error*: `ErrorState` with Retry.
  - *Stale*: Explicitly flag machines whose telemetry is `stale` or `disconnected` (never misreport stale telemetry as `down`, per CONTRACT §5) and show stale banner when live WS is offline.

### 4. Material Shortages & Open Purchase Requests
- **What it shows**: Materials currently below `min_stock`, materials with active shortages on open orders, and open `PurchaseRequest`s (`draft`/`sent`) with `needed_by` dates and stale cycle-count warnings (`MaterialOut.warnings`).
- **Real data source**: `GET /materials` (`MaterialOut`: `stock`, `held`, `available`, `min_stock`, `last_counted_at`, `warnings`) + `GET /purchase-requests` (`PurchaseRequestOut`: `material_id`, `quantity`, `needed_by`, `status`) + `GET /attention` (`kind = 'material_short'`).
- **Permission**: `materials.view` (hide `unit_cost` unless `prices.view`).
- **States**:
  - *Loading*: `LoadingSkeleton` rows.
  - *Empty*: `"No material shortages or open purchase requests."`
  - *Error*: `ErrorState` with Retry.
  - *Stale*: Highlight materials with stale stock counts (`warnings` from `last_counted_at`) and show live-refresh warning if `factory_action_applied` / WS is disconnected.

### 5. Schedule Bottlenecks (Most-Loaded Machines Next 7 Days)
- **What it shows**: Ranked list of machines/machine types by booked hours and overtime slots over the upcoming 7 days, highlighting machines near capacity or with maintenance windows overlapping active queues.
- **Real data source**: `GET /schedule?from=today&to=today+7d` (`backend/app/api/planning.py:schedule` returning `ScheduleSlotOut[]` with `machine_id`, `start_at`, `end_at`, `status`, `is_overtime`, and `MaintenanceWindowOut[]`) joined with `GET /machines`.
- **Permission**: `schedule.view`.
- **States**:
  - *Loading*: `LoadingSkeleton` bar rows.
  - *Empty*: `"No jobs scheduled in the next 7 days."`
  - *Error*: `ErrorState` with Retry.
  - *Stale*: Show timestamp and stale badge when WS is disconnected or schedule changed (`order_state_changed`, `machine_status_changed`, `factory_action_applied`) without successful refetch.

### 6. Incoming Client Requests & Unhandled Customer Replies
- **What it shows**: Orders in `RECEIVED` / `EXTRACTED` / `SENDER_REVIEW` / `NEEDS_FIELD_CHECK` awaiting intake triage, plus open `CustomerReply` items (`status = 'open'`) where a customer answered a counter-offer (`verdict`: `accepts` | `rejects` | `question`) and awaits sales confirmation. (In phase 2 Gmail integration, will naturally include newly ingested Gmail POs/replies via the same tables.)
- **Real data source**: `GET /orders` (filtered by intake states) + `GET /attention` (`kind IN ('person_needed','customer_replied')`) + `CustomerReply` (`GET /orders/{order_id}/customer-replies` for detail; a lightweight summary endpoint or extending `/attention` avoids N+1 queries on the dashboard).
- **Permission**: `orders.view` (and `email.view` for reply body/snippet preview once permissions merge).
- **States**:
  - *Loading*: `LoadingSkeleton` list.
  - *Empty*: `"No incoming client requests or unread customer replies."`
  - *Error*: `ErrorState` with Retry.
  - *Stale*: Show stale indicator if WS is disconnected or (in phase 2) if the shared Gmail connection requires reconnect (per CONTRACT §1).

### 7. Pending Approvals & Assistant Proposals
- **What it shows**: Unified queue of waiting order/re-plan approvals (`GET /approvals?status=waiting`, sorted by due date then wait time, flagging overdue reminders) alongside pending assistant `ActionProposal`s (`GET /action-proposals`, `status = 'pending'`, showing schedule/stock/breakdown proposals and conflicts), each linking directly to `/approvals/:id` or `/approvals?proposal=:id`.
- **Real data source**: `GET /approvals?status=waiting` (`backend/app/api/approvals.py`) and `GET /action-proposals` (`backend/app/api/action_proposals.py`).
- **Permission**: `approvals.view` (hide decide affordances unless `approvals.decide`).
- **States**:
  - *Loading*: `LoadingSkeleton` rows.
  - *Empty*: `"No approvals or proposals waiting."`
  - *Error*: `ErrorState` with Retry (handle 403 gracefully for roles without `approvals.view` by omitting the card rather than showing an error box).
  - *Stale*: Invalidate on `approval_created`, `order_state_changed`, `chat_proposal_changed`, `factory_action_applied`; show stale notice on WS disconnect (proposals can become `stale` on the backend if factory state moves).

---

## 3. Summary of Phase 2 Implementation Priorities

1. **Fix existing mismatches first**: rename "Quality & workflow diagnostics" heading (QC removed), gate cost charts (`energy_cost_daily`, `llm_cost_daily`) by capability (`prices.view`), and expand `LiveRefresh` to invalidate `["attention"]` on `order_state_changed`, `approval_created`, and `machine_status_changed`.
2. **Add operational snapshot row above historical charts**: Machine Availability (`GET /floor`), Delivery Risk Watchlist (`GET /orders` + `/attention`), Material Shortages (`GET /materials` + `/purchase-requests`), and Pending Approvals & Proposals (`GET /approvals` + `/action-proposals`), each permission-gated via `useCan(...)`.
3. **Add Schedule Bottlenecks & Incoming Client Requests** once the shared permission system (`feat/permissions`) and Gmail ingestion (phase 2) are merged, avoiding N+1 queries by adding a small aggregate query if needed.
