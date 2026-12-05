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
(pending)

### Gemini
(pending)

### Claude
- 2026-12-06: gate passed; worker chats `bypassPermissions` (Morphy chat metadata). `factory_eval` created,
  migrated, seeded (live `factory` untouched). 0012 round-trip verified. Focused tests: 19 passed.
