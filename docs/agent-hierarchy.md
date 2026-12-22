# Runtime agent hierarchy

```
Orchestrator
├── Order
├── Material
├── Planning
│   └── Simulator   (Line simulator scenarios; no process)
└── PLC             (read-only Modbus TCP adapter)
    ├── Monitoring
    └── Maintenance
```

The hierarchy is a **logical grouping and an ownership table**. It does not add processes or change
message routing: every agent keeps its own process, RabbitMQ queue and message contract, and the
orchestrator still sends each task directly to the agent that does it (`orchestrator/workflow.py`).
The grouping is published as `parent` in `GET /api/agents` and shown on the Agent Map roster.

Quality was retired with the QC department (migration 0009). When produced quantities
reach the job quantity, the planned material leaves stock and the order completes; quality checks and
delivery happen outside the app. Old quality messages stay in history.

## Ownership

| Node | Process | Owns (commands it handles / events it emits) | Retries | Failures |
|---|---|---|---|---|
| Orchestrator | `app.orchestrator` | Order workflow state, approvals, task dispatch, outbox events, notifications, huddles | Task timeouts and retries (`task_timeout`, `TASK_MAX_ATTEMPTS`); outbox republish keeps the same message id | Exhausted retries → order `FAILED` + `workflow_failed` notification to `orders.manage` |
| Order | `app.agents.order` | PO intake (IMAP / Gmail), extraction, customer replies, closing orders | Result redelivery deduplicated by message id | Extraction problems → flagged fields for Sales review; never a silent commitment |
| Material | `app.agents.material` | Stock checks, holds, purchase requests | Orchestrator retries the task | Result `failed` → orchestrator retry/fail path |
| Planning | `app.agents.planning` | Plan options, schedule locks, what-if | Orchestrator retries the task | Same as Material |
| Simulator (under Planning) | none (desktop engine) | Line simulator scenarios: the assistant's `prepare_line_simulation` copies a saved line (validated by `/sim-lines`) and the page runs `engine.ts` | n/a | Validation errors returned to the assistant; never touches the live schedule or machines |
| PLC | `app.agents.plc` (opt-in, `docker-compose.plc.yml`) | Reads coils/registers (FC1–4 only), validates, publishes `event.machine.raw` with `from_agent="plc"`, tracks connection/heartbeat health | Reconnect with backoff; deterministic uuid5 message ids so repeated polls do not duplicate effects | Connection loss / frozen heartbeat → telemetry `disconnected`/`stale` + deduped notification; **never** a machine breakdown |
| Monitoring | `app.agents.monitoring` | Consumes `event.machine.raw` (rejects readings whose sender does not match the machine's `data_source`), machine status, counts, delays | Consumer idempotency on message id | Invalid readings rejected and logged, not applied |
| Maintenance | `app.agents.maintenance` | Breakdowns and maintenance windows, machine unavailability | Consumer idempotency | Same as Monitoring |

`simulator` in `GET /api/agents` (demo mode only) is the demo-data generator, not the Line simulator; it is
a test data source outside the hierarchy and skips machines whose `data_source` is not `simulator`.
