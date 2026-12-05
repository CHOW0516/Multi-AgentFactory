# AI harness: task handoff

Contract: `docs/ai-harness.md` (read first). Base `4dddad3`, integration branch `feature/ai-harness`.
This record is separate from `AI_HANDOFF.md` (earlier assessment task; do not edit that file).
Each worker appends only to its own report section below.

## Approved scope and limits

- Plan approved by the user on 2026-12-06. Local commits on your feature branch only: no push, merge, deploy,
  or writes to the live `factory` database.
- Live provider spend: probe ≤ $0.10 (Codex); evaluation hard cap $5 total (Claude runs live evals).
- W10 decision: keep the row lock for now; compaction and other extra model calls must run outside it.

## Graphify (source revision 4dddad3, fresh; do not rebuild)

Queries already run (do not repeat): chat request handling/persistence; history/context assembly; provider
conversion; tools/authorization/proposals; token/cost limits. Keyword BFS is noisy here; use
`graphify explain "<symbol>"` / `graphify path` for specific symbols, then read bounded ranges.

## Verified evidence (W1–W14)

| # | Finding | Evidence |
|---|---|---|
| W1 | Malformed tool-call JSON becomes `{}` and executes (get_order then uses the open order) | `llm/client.py:158-161` |
| W2 | Missing usage recorded as 0 tokens / $0, escaping the daily limit | `client.py:291-296` |
| W3 | cached/reasoning tokens, chat-entry link and latency not stored | `client.py:293`, `models/system.py LlmCall` |
| W4 | Chat `length` stop not handled; 19 % of production final answers truncated at 1000 tokens | `client.py:302`, `api/chat.py:73`, `llm_calls` |
| W5 | Memory = fixed last 3 turns of final text; no budget, no summary | `chat.py:72`, `:717-726`, `:760-762` |
| W6 | Tool results unbounded and resent every round; row caps with no "more" signal | `chat.py:139`, `:385-388`, `:661` |
| W7 | Final round still sends tools; server text injected with role `user` | `chat.py:599-615` |
| W8 | Server context mixed into user text; volatile time/proposal JSON in the system prompt (cache prefix) | `chat.py:536`, `:562-583` |
| W9 | Client disconnect cancels inline processing → turn re-run → double LLM spend | `chat.py:852`, `:813-826`, `client.py:245` |
| W10 | One DB transaction + row lock held across up to 6×180 s provider calls | `chat.py:813-818`, `client.py:43` |
| W11 | Tool args checked only for unknown keys (no types/required) | `chat.py:301` |
| W12 | No duplicate-call or no-progress detection; no recorded stop reason | `chat.py:598-667` |
| W13 | Opaque fields on tool calls (Gemini 3 thought signatures) dropped; Grafilab behaviour unverified | `client.py:150-163`, `:107-112` |
| W14 | `AI_PRICES` cached price = input price for gemini; Grafilab rate unverified | `.env` |

Keep: request-id dedupe, post-queue permission reload, server-side tool capability checks, one draft per turn keyed
by request id, draft-time re-check, "tool output is data" instruction, per-thread ordering, daily limits.

## Evaluation (owned by Gemini to build; Claude runs live)

`backend/evals/` with:

- `tasks.json`: ~20 tasks. Each: `id`, `category`, `user` (seeded email), `turns` (list of messages, optional
  `before` SQL-free fixture actions such as changing stock through existing model code), and graders:
  `must_call`, `must_not_call`, `answer_any` (regexes; language-tolerant), `answer_none`,
  `no_proposal`/`proposal_kind`, `max_tool_calls`.
  Categories: simple facts; multi-tool order investigation; shortage with stock changed between turns; schedule
  proposal with constraints; follow-up 2 and 6 turns back ("that order", "use the earlier date"); long thread with
  corrections; English, Chinese, Malay; large list results; permission downgrade mid-thread; injected PO/email text.
- `run_eval.py`: drives the real path (`queue_turn` → `process_chat_turn`) against `factory_eval`; `--trials N`;
  `--provider fake|live`; `--budget-usd X` stops before exceeding X (sum of `llm_calls.cost_usd` since start).
  Per task/trial output JSONL: pass/fail per grader, tool calls, duplicate calls, rounds, tokens in/out/cached/
  reasoning (null = unavailable, never 0), summary calls and cost, total cost, latency, stop reason, errors.
  Must work on the base code (no 0012-only fields required) so the baseline runs before any runtime change.
- `README.md`: how to run; how to reset `factory_eval` (`python -m app.simulator reset` with
  `DATABASE_URL` → factory_eval only).

## Assignments

### Codex — `chat-mxaz6aym`, worktree `D:/Projects/maf-wt/harness-codex`, branch `feature/harness-codex`

1. Live probe (≤ $0.10, ≤ 4 calls, small max_tokens) with the existing client settings. Report only: whether tool
   calls carry extra fields (names only, e.g. `extra_content`), whether a second round without them succeeds,
   `usage` field names present (cached/reasoning), `finish_reason` values, whether `tool_choice:"none"` is
   accepted, and whether `reasoning_effort` is accepted and changes `completion_tokens`. Never print the key or
   opaque values.
2. Implement §3.1 (W1, W2, W3, W4 plumbing, W13 if the probe shows fields), `ContextTooLarge` preflight.
3. W9: HTTP handler waits only; processing stays in the worker (no double spend on disconnect). Keep ordering and
   request-id behaviour.
4. Tests (mocked provider): malformed args never executed; missing usage charged as estimate; cached/reasoning
   stored; provider_extra round-trip; preflight overflow; disconnect does not re-run; concurrent duplicate
   request ids.
5. Later: independent review of Gemini's compaction and tool changes.

### Gemini — `chat-mxaz6aoh`, worktree `D:/Projects/maf-wt/harness-gemini`, branch `feature/harness-gemini`

1. FIRST: the evaluation harness above, committed on its own (no runtime changes in that commit), with a fake-
   provider self-test. Hand it to Claude for the live baseline before changing runtime behaviour.
2. Then §3.2–3.3: `build_history` (budget-based), tagged server context, stable system prefix (W5, W8);
   `maybe_compact` (CAS, bounded, idempotent, failure-safe, transcript-only, permission-safe).
3. Tools (W6, W7, W11, W12): JSON-schema validation of arguments; whole-item result caps with
   `truncated/total/next` and filters or offset where results are large; final round `tool_choice="none"` (or no
   tools, per Codex's probe) and no fake user message; per-turn read cache keyed by user+tool+args, cleared after
   a draft; independent reads concurrently; proposals sequential; explicit stop reasons in `entry.details["stop"]`.
4. UI: minimal indicators for "earlier conversation summarised" and "lookup limit reached" (follow existing chat
   components; no prompts or reasoning shown).
5. Tests: no orphan tool messages (property-style), budget selection incl. Chinese/Malay text, CAS race, failed
   summary keeps old state, legacy mode equals old behaviour.

Until Codex's `call_ai` changes land, code against the §3.1 signatures; Claude merges `feature/harness-codex`
into the integration branch and tells you when to rebase.

## Reports

### Codex

- 2026-12-06: implemented the owned client/accounting/preflight and disconnect-recovery changes on
  `feature/harness-codex` from `747dc8c`. **Integration dependency: W1 is not closed in this isolated branch.**
  `respond` is Gemini-owned and still ignores the new `input_error`; Claude was asked in this chat to authorize
  the narrow guard/history change or leave it to Gemini. No out-of-ownership runtime or fixture changes made.

#### Probe: documented versus observed

- Exactly four live completion requests using the compose project's existing client settings; `max_tokens=192`
  each, no retries, no DB access from the probe. Aggregate reported usage: 149 prompt / 405 completion tokens;
  configured-tariff cost $0.00106526, below the $0.10 cap. No keys, response text, or opaque values printed/saved.
- [Google's OpenAI compatibility documentation](https://aistudio.google.com/docs/openai) documents
  `reasoning_effort` and thought-signature compatibility; [Google's signature guidance](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking/thought-signatures)
  requires preserving returned continuation signatures. These are upstream semantics, not verified Grafilab guarantees.
- Observed tool-call extras: none, including no extra fields inside `function`. First `finish_reason=tool_calls`;
  second round with only standard tool-call fields and `tool_choice="none"` succeeded with `finish_reason=stop`.
  Since no extras were returned, this does **not** establish that stripping an actual signature is safe.
- Usage field names present on all four replies: `prompt_tokens`, `completion_tokens`, `total_tokens`,
  `completion_tokens_details`, `grafilab_cost`, `grafilab_cost_currency`.
  Nested `completion_tokens_details.reasoning_tokens` present; `prompt_tokens_details` / cached fields absent.
- `reasoning_effort="low"` and `"high"` both accepted for identical arithmetic prompts; reported completion
  tokens were 69 and 187 respectively, both `finish_reason=stop`. One sample each does not establish a stable
  causal/token-saving rate. No cached-price change or runtime reasoning-effort policy added.

#### Changed symbols (worktree line numbers)

- `backend/app/llm/tokens.py:11` `Limits`; `:16` `model_limits`; `:26` `estimate_tokens`; `:33`
  `estimate_request_tokens`: configured limits with 128000/8192 fallback; separate ASCII/non-ASCII estimates;
  tools, schema, and message overhead included.
- `backend/app/llm/client.py:68` `ContextTooLarge`; `:78` `Usage`; `:88` `AiResult`: additive usage/stop plumbing.
  `:123` `to_provider_messages` / `:178` `from_provider_reply`: opaque top-level tool-call fields round-trip;
  invalid/non-object/empty/null/non-finite JSON arguments yield `{}` plus nonempty `input_error`, never silently
  look like valid empty arguments. Valid `{}` remains allowed.
- `backend/app/llm/client.py:282` `record_call`; `:320` `call_ai`: summary purpose, optional `tool_choice` and
  `chat_entry_id`, output cap and pre-send context check; missing/partial/invalid token totals charge estimated
  input plus the entire output budget with `usage_reported=False`. Cached/reasoning absence stays null;
  explicit zero stays zero. Store all 0012 accounting fields and monotonic provider latency. Unstructured
  `length` returns normally; structured `length` still raises after accounting. Public additions exported by
  `backend/app/llm/__init__.py:1`.
- `backend/app/llm/usage.py:17` `current_chat_entry`; `backend/app/api/chat.py:795` `process_chat_turn`: reuse
  the existing context-variable pattern to link worker model calls to their entry, reset in `finally`.
  `backend/app/api/chat.py:845` `replay_turn`: poll only; existing lifespan workers own model processing.
  Ordering locks, request-ID dedupe, authorization reload, and proposal semantics retained.
- `backend/tests/foundation/test_llm_harness.py:44` onward: parser, opaque round-trip, accounting/null-vs-zero,
  daily-limit fallback, stop reason, output/context limits, and multilingual estimate regressions.
- `backend/tests/orchestrator/test_chat_recovery.py:22`, `:43`, `:59`, `:140`: plain/NDJSON HTTP replies with
  lifespan workers; concurrent duplicate requests/409 conflict; cancelled replay during a blocked provider
  call preserves a single worker call, stored entry link and completed reply; concurrent workers preserve order.

#### Verification

- Initial new-test run failed collection because `ContextTooLarge` did not yet exist. First implemented
  client slice: **35 passed**; initial recovery suite: **38 passed**; expanded adjacent checks: **48 passed**.
- Final fresh command, from `D:/Projects/Multi-AgentFactory`, used the contract section 5 compose invocation,
  `-v D:/Projects/maf-wt/harness-codex/backend:/app`, and `TEST_DATABASE_URL` pointing only to
  `factory_test_codex` (password read in memory, never printed):
  `migrate python -m pytest -q -p no:warnings tests/foundation/test_llm.py tests/foundation/test_llm_harness.py tests/orchestrator/test_chat_recovery.py tests/domain/test_chat_threads.py tests/domain/test_audit_fixes.py::test_unpriced_model_is_refused tests/domain/test_audit_fixes.py::test_truncated_structured_reply_is_not_parsed tests/foundation/test_messaging.py::test_handler_llm_usage_is_reported_on_result`
  — **50 passed in 121.05s**, exit 0.
- Same worktree mount: `python -m ruff check app/llm tests/foundation/test_llm_harness.py tests/orchestrator/test_chat_recovery.py`
  — all checks passed; `python -m ruff format --check` on those paths — 7 files already formatted.
  `git diff --check` passed. No push, merge, deployment, or writes to live `factory`.

#### Remaining integration work and uncertainty

- **Required before integration acceptance:** Gemini's `respond` must return an error tool result when
  `block.input_error` is set, before dispatching any read/proposal, and include `block.provider_extra` when
  rebuilding assistant history. Parser rejection and conversion round-trip are tested; end-to-end malformed
  tool non-execution is **not** claimed against the currently unguarded caller. Add/run that integration test
  after the guard lands. W4 answer/truncation handling remains Gemini's caller work.
- Existing streaming tests (`tests/domain/test_chat_actions.py` and similar users of the shared `client`) use
  `ASGITransport` without lifespan workers. They need explicit worker/lifespan setup after worker-only replay;
  the shared `tests/conftest.py` is outside Codex ownership. Claude was asked to own/authorize that fixture
  change. Those streaming suites were not run; the two new HTTP smoke cases explicitly start real lifespan.
- Token estimates are conservative heuristics, not the provider tokenizer or exact image/PDF accounting;
  unreported usage may overcharge the local daily budget. Cached tariff remains unverified. Four small calls
  cannot prove all continuation formats or reasoning behavior. Worker/process-crash exactly-once billing and
  the long row-lock transaction (W10) remain unchanged; only HTTP replay cancellation is addressed here.

### Gemini
(pending)

### Claude
- 2026-12-06: gate passed; worker chats `bypassPermissions` (Morphy chat metadata). `factory_eval` created,
  migrated, seeded (live `factory` untouched). 0012 round-trip verified. Focused tests: 19 passed.
