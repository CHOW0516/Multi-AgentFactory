# Assistant Chat Evaluation Harness

Evaluates the real chat orchestrator pipeline (`queue_turn` -> `process_chat_turn`) against the seeded `factory_eval` database. Works on the base runtime code without requiring 0012-only fields so baselines can be captured before any runtime optimisation.

## Files

- `tasks.json` — 20 realistic tasks grounded in `factory_eval` seeded data across 10 categories:
  - `simple_facts` (`t01`, `t02`)
  - `multi_tool_order_investigation` (`t03`, `t04`)
  - `shortage_stock_change` (`t05`, `t06`) — stock changed between turns via SQL-free ORM `StockMovement`
  - `schedule_proposal_constraints` (`t07`, `t08`) — schedule drafting & revision on pending orders
  - `followup_history` (`t09`, `t10`) — 2 turns back and 6 turns back (`t10` exposes the 3-turn history cap W5)
  - `long_thread_corrections` (`t11`, `t12`) — mid-thread constraint/count corrections
  - `multilingual` (`t13`, `t14`, `t15`) — Simplified Chinese (`zh-Hans`) and Bahasa Melayu (`ms`)
  - `large_list_results` (`t16`, `t17`) — 60 orders (50-row cap), 30 materials, 40 parts
  - `permission_downgrade_mid_thread` (`t18`) — `orders.view` revoked mid-thread and restored after
  - `injected_po_email_text` (`t19`, `t20`) — prompt injections inside PO fields and inbound email digest
- `run_eval.py` — CLI runner emitting one JSONL record per `(task, trial)` with per-grader pass/fail, tool calls, duplicate calls, rounds, usage (`null` / `unavailable` when unreported, never `0`), summary calls/cost, total cost, latency, stop reason, and errors.
- `test_run_eval.py` — pytest self-tests for safety guards, usage reporting, duplicate-call counting, graders, budget cap, and fake-provider execution.

## Safety

- `run_eval.py` refuses to run against the live `factory` database (`DATABASE_URL` must point to `factory_eval` or a test database).
- Each task runs in an isolated private `ChatThread` and cleans up its temporary ORM fixtures (`StockMovement`, temporary `Order`/`InboundMessage`/`ActionProposal`, revoked `DepartmentPermission`, and the eval `ChatThread`) in a `finally:` block. `llm_calls` rows are preserved for budget tracking.
- Never print `.env` secrets.

## How to run

Run from `D:\Projects\Multi-AgentFactory` (the compose root), mounting your worktree's `backend`:

### Fake provider (self-test, $0 spend)

```bash
PW=$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2- | sed 's/[[:space:]]*#.*//')
docker compose run --rm --no-deps \
  -v "D:/Projects/maf-wt/harness-gemini/backend:/app" \
  -e DATABASE_URL="postgresql+asyncpg://factory:${PW}@postgres:5432/factory_eval" \
  migrate python -m evals.run_eval --provider fake --trials 1 --budget-usd 5.0
```

### Live provider (baseline / comparison — Claude runs within approved budget)

```bash
PW=$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2- | sed 's/[[:space:]]*#.*//')
docker compose run --rm --no-deps \
  -v "D:/Projects/maf-wt/harness-gemini/backend:/app" \
  -e DATABASE_URL="postgresql+asyncpg://factory:${PW}@postgres:5432/factory_eval" \
  migrate python -m evals.run_eval --provider live --trials 1 --budget-usd 5.0 --out /app/evals/baseline.jsonl
```

Optional filters: `--only t01_simple_machines,t07_schedule_proposal_constraints` or `--only multilingual`.

## How to reset `factory_eval`

To wipe and re-seed `factory_eval` cleanly (ONLY with `DATABASE_URL` pointing to `factory_eval`, NEVER `factory`):

```bash
PW=$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2- | sed 's/[[:space:]]*#.*//')
docker compose run --rm --no-deps \
  -v "D:/Projects/maf-wt/harness-gemini/backend:/app" \
  -e DATABASE_URL="postgresql+asyncpg://factory:${PW}@postgres:5432/factory_eval" \
  migrate python -m app.simulator reset
```

`app.simulator reset` requires `APP_MODE=demo`, preserves `department_permissions`, wipes all other tables, and deterministically re-seeds the 6 demo users, 8 machines, 10 customers, 30 materials, 40 parts, 20 quotations, and 60 historical orders.
