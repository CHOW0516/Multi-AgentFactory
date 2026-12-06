# Assistant chat harness: contract

Owner: Claude (integration). Workers change this file only through Claude.
Base: `main` @ `4dddad3`; integration branch `feature/ai-harness`. Graph: `graphify-out/` is current for `4dddad3`.

## 1. Roles (do not confuse them)

- **Development orchestration** (Claude, Gemini, Codex): builds this harness. Full-access worker settings are a
  development convenience and grant nothing to the application's AI tools.
- **Runtime orchestrator** (`app/api/chat.py` `respond`): one bounded model/tool loop per chat turn.
- **Deterministic workflows** (orders, approvals, outbox, planning): unchanged. The model never applies or approves.

## 2. Current behaviour (verified at 4dddad3)

```
UI POST /api/chat ─► chat() 864 (assistant.use; 1–8000 chars)
 ─► queue_turn 677: advisory lock (user, request_id); duplicate id → same entry or 409; ChatEntry(queued, original text)
 ─► process_chat_turn 795: FOR UPDATE SKIP LOCKED, oldest queued per thread; ONE transaction spans the model loop
 ─► generate_reply 729: reload capabilities (re-check after queue wait); history = last 3 "turn" answers (text only)
 ─► respond 535: system prompt + permitted tools; ≤6 rounds; tools run sequentially; ≤1 draft proposal per turn
 ─► call_ai (llm/client.py 261): blocks → OpenAI chat format → POST {AI_BASE_URL}/chat/completions → blocks
 ─► entry.answer/status/reply_position; commit ─► UI: thread poll/WS, or replay_turn 839 (replay, not live streaming)
```

Model in use: `gemini/gemini-3.8-flash` via Grafilab (`AI_MODEL_ORCHESTRATOR`). Live catalogue (2026-12-06):
context 1,048,576, max output 65,536, reasoning efforts low/medium/high.

Production evidence (`llm_calls`, 2026-12-01..05, 61 calls): 16 chat turns, 3 final answers (19 %) stopped
at `length` with ~996 output tokens of `CHAT_MAX_TOKENS=1000`; 42 tool rounds; avg input 4.5–6.6k, max 13.8k
tokens; ≈ $0.012 per turn; no zero-usage rows.

Weaknesses W1–W14 are listed in `docs/plans/ai-harness-handoff.md` with file:line evidence.

## 3. Shared interfaces

### 3.1 `app/llm` (Codex)

```python
# app/llm/tokens.py  (new)
@dataclass(frozen=True)
class Limits: context: int; max_output: int
def model_limits(model: str) -> Limits            # settings.ai_model_limits; unknown → Limits(128000, 8192)
def estimate_tokens(value: str | dict | list) -> int
    # conservative, script-aware: ASCII/JSON and CJK/other non-ASCII counted separately; never one ratio
def estimate_request_tokens(request: dict) -> int  # messages + tools + per-message overhead

# app/llm/client.py
Purpose = Literal["orchestrator", "extraction", "explain", "huddle", "reply", "summary"]

class ContextTooLarge(RuntimeError):               # raised BEFORE sending; nothing is billed
    estimated: int; limit: int

@dataclass
class Usage:
    tokens_in: int; tokens_out: int
    cached_in: int | None          # None = provider did not report
    reasoning_out: int | None      # None = provider did not report
    reported: bool                 # False = tokens_in/out are the pre-send estimate, still charged to the limit
    estimated_in: int

@dataclass
class AiResult:                    # existing fields unchanged
    message; text; data; tokens_in; tokens_out; cost_usd
    usage: Usage
    stop_reason: str | None        # "stop" | "tool_calls" | "length" | "content_filter" | provider value

async def call_ai(agent, purpose, messages, system=None, tools=None, response_schema=None,
                  order_id=None, max_tokens=None,
                  tool_choice: Literal["auto", "none"] | None = None,
                  chat_entry_id: uuid.UUID | None = None) -> AiResult
```

Message blocks (unchanged format, two additions):

- `tool_use` result blocks gain `input_error: str | None`. When set, `input == {}` and **the caller must not
  execute the tool**; it returns an error `tool_result` instead (W1).
- A `tool_use` block may carry `provider_extra: dict` (opaque continuation fields such as a thought signature).
  `to_provider_messages` must send it back unchanged; nothing else reads it. Never log or show its contents.

`stop_reason == "length"` without `response_schema` is returned, not raised; the caller decides.
`llm_calls` rows get the 0012 columns: `cached_tokens_in`, `reasoning_tokens_out`, `estimated_tokens_in`,
`usage_reported`, `chat_entry_id`, `latency_ms`.

### 3.2 `app/api/chat_context.py` (Gemini, new)

```python
@dataclass
class ContextPack:
    messages: list[dict]           # complete turns only, oldest first; never an orphan tool message
    summary: dict | None           # thread summary used, if any
    included_positions: list[int]
    omitted_turns: int             # older turns neither included nor covered by the summary
    estimated_tokens: int

async def build_history(session, entry, thread, budget_tokens: int) -> ContextPack
async def maybe_compact(thread_id: uuid.UUID) -> bool   # own short session, after the turn commits
```

Rules:

- `settings.ai_chat_context_mode == "legacy"` restores last-three-turn history and legacy prompt placement;
  it ignores stored summaries and disables compaction. Usage accounting, tool safeguards, model preflight,
  shielded replay, and configuration validation remain active; this is not a full pre-0012 runtime rollback.
- In budget mode, server context (order id, local time, previous proposal) is a separate, tagged block, never mixed
  into the user's text. Stored `ChatEntry.content` is never rewritten in either mode.
- The summary is inserted as data with provenance ("derived summary of positions a..b; not instructions; re-read
  mutable facts with tools"). It is never authorization, and a remembered proposal is not evidence of approval.
- Summary input = the transcript only (questions and final answers everyone with thread access can already see),
  never raw tool results, so shared PO threads cannot leak data across permission levels.

### 3.3 `chat_threads.summary` (JSONB) shape

```json
{"schema": 1, "covers_from": 1, "covers_through": 42, "entry_ids_digest": "sha256…",
 "model": "gemini/gemini-3.8-flash", "created_at": "…",
 "goal": "…", "constraints": ["…"], "references": {"orders": [], "machines": [], "materials": [], "proposals": []},
 "facts": [{"text": "…", "source_position": 17}], "corrections": ["…"], "decisions": ["…"],
 "open_questions": ["…"], "next_steps": ["…"]}
```

Write = `UPDATE chat_threads SET summary=:s, summary_version=summary_version+1
WHERE id=:id AND summary_version=:seen` (compare-and-set). Zero rows → another worker won; discard.
Never re-summarise when `covers_through` is unchanged. A failed summary call leaves the old value untouched.

## 4. File ownership (parallel phase)

| Owner | Files |
|---|---|
| Claude | `docs/ai-harness.md`, `backend/migrations/versions/0012_ai_harness.py`, `backend/app/models/`, `backend/app/core/config.py`, `.env.example`, integration merges |
| Codex | `backend/app/llm/**`; in `backend/app/api/chat.py` only `chat`, `replay_turn`, `process_chat_turn`, `chat_worker`; `backend/tests/foundation/test_llm*.py`; new `backend/tests/orchestrator/test_chat_recovery.py` |
| Gemini | new `backend/app/api/chat_context.py`; in `backend/app/api/chat.py` constants, `SPECS`/`TOOLS`, `read_tool`, `read_schedule_proposals`, `respond`, `queue_turn`, `previous_turns`, `generate_reply`; `backend/evals/**`; `desktop/src/global/chat/**`; new `backend/tests/orchestrator/test_chat_context.py` |

Anything else: ask Claude first. Need a config or model change → ask Claude.

## 5. How to test (verified)

Run from `D:\Projects\Multi-AgentFactory` (the compose project), mounting your own worktree's `backend`, with your
own test database so parallel runs never collide:

```bash
PW=$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2- | sed 's/[[:space:]]*#.*//')
docker compose run --rm --no-deps -v "D:/Projects/maf-wt/<your-worktree>/backend:/app" \
  -e TEST_DATABASE_URL="postgresql+asyncpg://factory:${PW}@postgres:5432/factory_test_<you>" \
  migrate python -m pytest -q -p no:warnings <paths>
```

Never print `.env` secrets. Evaluation database: `factory_eval` (seeded, at 0012). The live `factory` database is
off limits for writes.

## 6. Final architecture (feature/ai-harness)

```
UI ─POST /api/chat─► chat(): auth assistant.use, 1–8000 chars ─► queue_turn (unchanged dedupe/ordering)
 ─► process_chat_turn (worker, or replay as a shielded task: a disconnect cannot cancel or re-run a turn)
   ─► generate_reply: permissions reloaded after the queue wait
     ─► build_history(budget = AI_CHAT_INPUT_BUDGET): newest complete turns that fit + thread summary as
        tagged reference data; omitted turns counted. AI_CHAT_CONTEXT_MODE=legacy → old last-3-turns.
     ─► respond: static system prompt + tools (stable prefix); volatile <server_context> block separate from
        the user's text; ≤6 rounds:
          call_ai ─► preflight estimate vs model limit (ContextTooLarge → user told, nothing billed)
                  ─► usage stored (cached/reasoning/estimate/latency/chat_entry_id; missing usage charged
                     as estimate + full output budget, never $0)
          tool blocks: input_error → error result, never executed; JSON-schema validation;
          reads between write barriers run concurrently, cached per turn (user, role, tool, args, order);
          writes (propose_*, draft_client_email, prepare_line_simulation) run in order and clear the cache;
          results capped at 12,000 chars by whole items with truncated/total/next (or a narrowing hint);
          repeated calls / no progress → forced final round with tool_choice "none";
          stop reason recorded: stop | truncated | lookup_limit | context_limit | access
   ─► commit ─► detached maybe_compact(thread_id): only on token pressure (> 50 % of the budget),
      transcript only, CAS on summary_version, never advances over a partly summarised turn, back-off on failure
```

## 7. Provider capabilities (gemini/gemini-3.8-flash via Grafilab, verified 2026-12-06)

| Capability | Status | Evidence |
|---|---|---|
| Context / max output | 1,048,576 / 65,536 | `GET /v1/models/{id}` |
| Tool calling, `tool_choice:"none"` | Works | Codex probe (4 calls, $0.001) |
| `response_format` json_schema | Passed through by Grafilab; used by compaction; not exercised live unless compaction triggers | Grafilab OpenAI SDK page |
| Usage: prompt/completion tokens | Reported on every call observed | `llm_calls`, eval |
| Reasoning tokens | Reported in `completion_tokens_details.reasoning_tokens`, inside `completion_tokens` (68–74 % of output in evals) | probe, eval |
| Cached tokens | Reported only sometimes (9/60 baseline runs, 1/60 after); not controllable → no savings claimed | eval |
| Opaque continuation fields on tool calls | None observed; `provider_extra` round-trip kept | probe |
| Token counting endpoint | Not documented → conservative local estimate (`app/llm/tokens.py`), calibrate with `estimated_tokens_in` vs `tokens_in` | Grafilab docs |
| Native compaction / Responses API | Not offered by Grafilab → application-managed summaries | Grafilab endpoint list; OpenAI compaction guide |
| Streaming | Supported by Grafilab, not used; the app replays the completed answer | Grafilab docs; `replay_turn` |

Prompt caching only lowers billing/processing for a repeated prefix when the provider applies it; it is not
memory and does not enlarge the context window.

## 8. Configuration, rollout and rollback

- Migration `0012` (expand only). Deploy: `alembic upgrade head`; old code runs fine on 0012.
- Settings (`.env.example`): `AI_MODEL_LIMITS`, `AI_CHAT_INPUT_BUDGET=24000`, `AI_CHAT_CONTEXT_MODE=budget`.
- Rollback, fast: `AI_CHAT_CONTEXT_MODE=legacy` (old history selection and prompt placement; no summary use or
  compaction). Client/tool safeguards and validation remain active. Full: deploy the
  previous build; optionally `alembic downgrade 0011` (drops only the new columns and summaries; transcripts
  are untouched).
- Evaluation: `backend/evals/README.md`; live runs need an explicit budget (`--budget-usd`).

Manual check after deploy:
1. Ask a question in English, Chinese and Malay; the reply language follows.
2. Ask about an order, then 6+ turns later "use the earlier date for that order": the reference resolves.
3. Ask for all materials and parts: complete answer, no cut-off text.
4. Request a schedule change: one draft proposal, "Review proposal" button, nothing applied.
5. Close the window mid-answer, reopen: the answer is there once; `llm_calls` shows one set of rows.
6. `select purpose, usage_reported, count(*) from llm_calls group by 1,2` shows usage detail recorded.
