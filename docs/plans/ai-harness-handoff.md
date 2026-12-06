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

#### Review follow-up: attachment preflight and shielded replay (2026-12-06)

This follow-up supersedes the worker-only replay / shared-fixture recommendation above. Claude assigned the
`input_error` guard and `provider_extra` history changes to Gemini; `respond` remains untouched. No shared
fixture, CJK ratio, output-cap policy, config, model, or pricing changes; no additional live calls.

- Reproduced the blocker first: new 5 MiB PDF/image tests both failed with `ContextTooLarge` at about 2.33M
  estimated tokens against a 1,048,576-token context. `backend/app/llm/tokens.py:33`
  `estimate_request_tokens` now replaces only provider `image_url` parts in the estimate with a small marker
  and reserves **32,768 tokens per PDF / 4,096 per image**, independent of base64 size. The provider payload
  itself is not changed. Text/tools/schema estimation is unchanged. The `shortcut:` comment at `:41` states
  when to replace the fixed allowance with page/resolution accounting.
- These are local conservative allowances for ordinary PO attachments, rounded above the
  [Google Gemini CLI's fixed estimates](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/utils/tokenCalculation.ts)
  (25,800/PDF, modeled as about 100 pages; 3,000/image). They are not a provider-certified upper bound for
  arbitrary page counts or resolutions. Extremely long PDFs can be underestimated; calibration/page-aware
  counting remains future work. Encoded byte length is not model token count.
- `backend/tests/foundation/test_llm_harness.py:165` verifies a 5 MiB `document_block` and image reach the
  mocked provider intact, while adding genuinely oversized text still raises before a second provider call.
- `backend/app/api/chat.py:845` `replay_turn` again drives processing immediately. Each processing task is
  retained in `app.state.chat_turn_tasks`, awaited through `asyncio.shield`, and discarded on completion.
  Its callback retrieves and logs exceptions with traceback, including after the response disconnects.
  Existing row locks and worker recovery remain unchanged. No idle worker-poll latency is added.
- `backend/tests/orchestrator/test_chat_recovery.py:22`, `:56`, `:125` cover plain/NDJSON HTTP replies with
  the unchanged, lifespan-free client fixture; cancellation during a blocked provider call leaves the
  processing task alive, commits a complete entry and exactly one LLM row linked to it, and cannot be claimed
  again by a worker; detached failure logs and task-reference cleanup are verified.

**Complete current `call_ai` caller audit** (paths relative to `backend/app/`; call-site lines; owners unchanged):

| Caller | Preflight assessment |
| --- | --- |
| `agents/order/extraction.py:586`, `read_purchase_order` | PDF/image parts get the attachment allowance. Extracted text layers remain text; truly oversized text still intentionally raises. Schema/system overhead is counted. |
| `agents/order/extraction.py:615`, email cross-check | Body capped at 20,000 characters; normal configured/fallback context accommodates this plus schema/system/output. Existing `except Exception` at `:621` preserves comparison-failed handling. |
| `agents/huddle.py:45`, `give_view` | Text-only facts; estimation unchanged. No hard global facts-size bound; genuinely oversized inputs fall back to facts via `except Exception` at `:52`. Success/fallback tests pass. |
| `orchestrator/huddles.py:269`, `decide` | Text-only facts/options; unchanged estimation. Unbounded aggregate facts can legitimately exceed context; `except Exception` at `:280` retains no-pick fallback. Huddle tests pass. |
| `agents/order/replies.py:90`, `read_reply` | Body capped at 20,000 characters by `capture` at `:132`; saved offer is additional text. Estimation unchanged; `except Exception` at `:106` retains unread fallback for genuine overflow. Reply tests pass with IMAP test mode. |
| `mail/digest.py:268`, `summarize_inbox` | At most 15 records, each with 300-character snippet and stored sender/subject bounds of 300/500; even 4-byte non-ASCII text remains below the 128K fallback with overhead/output. Existing narrow fallback does not catch `ContextTooLarge`, but these bounds fit. Digest tests pass. |
| `api/chat.py:607`, `respond` (assistant explanations) | No separate runtime `purpose="explain"` call exists in this checkout. Chat explanations use this site. Text/tools estimation is unchanged; genuinely unbounded tool results can still exceed context (Gemini's W6/budget work). Existing chat tests pass. |

There are no other runtime `call_ai` sites in `backend/app`. This patch removes false attachment-byte
overflows at all current media producers; it does not assert that arbitrary unbounded text can never trigger
the intentionally retained preflight check. In particular, huddle/reply fallbacks and primary extraction's
genuine oversized-text error are preserved, rather than bypassing preflight by purpose.

**Fresh verification** (contract section 5 compose command, own backend mount, `factory_test_codex` only):

- Required/client/recovery plus existing chat: **63 passed in 99.76s**, exit 0. Paths:
  `tests/foundation/test_llm.py tests/foundation/test_llm_harness.py tests/orchestrator/test_chat_recovery.py tests/domain/test_chat_actions.py tests/domain/test_chat_threads.py`, plus six `tests/orchestrator/test_operations.py` nodes:
  `test_chat_refuses_mutation`, `test_chat_finds_machine_by_code`, `test_chat_unknown_machine_code_and_last_round`,
  `test_chat_lists_all_materials_and_respects_permissions`, `test_chat_lists_workspace_records_with_permissions`,
  `test_ping_get_order_carries_progress_and_stage_guidance`.
- Existing chat counts within that run: `test_chat_actions.py` **7**, `test_chat_threads.py` **3**, selected
  operations **6**, all unchanged and passing (**16 existing cases**); new recovery **6**; LLM **41**.
  Specifically, the former worker-only regression affected these now-passing streaming cases (one-line cause
  for each: replay waited forever because the plain ASGI client starts no lifespan workers):
  `test_count_uses_explicit_approval_once` (en / zh-Hans / ms),
  `test_machine_and_breakdown_proposals_are_isolated`, `test_chat_can_revise_a_future_slot_and_recheck_machine`,
  `test_pending_proposal_notifies_its_manager_once` (all in `tests/domain/test_chat_actions.py`), and
  `test_chat_refuses_mutation`, `test_chat_finds_machine_by_code`, `test_chat_unknown_machine_code_and_last_round`,
  `test_ping_get_order_carries_progress_and_stage_guidance` (all in `tests/orchestrator/test_operations.py`).
  **No existing chat/streaming failures remain; no `conftest.py` change is needed.**
- Caller suites: `tests/domain/test_order.py tests/orchestrator/test_huddles.py tests/domain/test_customer_replies.py tests/mail/test_digest.py`.
  First run with Compose defaults: **30 passed, 9 failed, 1 skipped** in 82.60s. Eight failures were IMAP tests
  bypassed by the configured mail source (`agents/order/mail.py:126` early return). Reran with the test-only
  `-e MAIL_SOURCE=imap`: **38 passed, 1 failed, 1 skipped** in 103.18s. Remaining failure:
  `tests/domain/test_order.py::test_confidence_quotation_and_revised_po` at `:102` expects an immediate
  `event.order.revised` despite mismatches/fields needing review. Successful extraction assertions preceding
  it pass; unchanged `agents/order/extraction.py:511` withholds that event until those checks clear.
  Those caller/test files have no diff from `747dc8c`; no `ContextTooLarge` failure occurred. Live test skipped.
- Ruff check passed; Ruff format check: 7 files already formatted; `git diff --check` passed.
  Remaining limits: fixed attachment heuristics, the unrelated revision-event assertion above, Gemini's
  pending caller guard/history work, and worker/process-crash billing behavior. No push/merge/live DB writes.

#### Pre-merge acceptance verification — `40c25c4` (2026-12-06)

- Required `git merge --ff-only feature/ai-harness` completed on `feature/harness-codex`, advancing from
  `57f34bd` to `40c25c4a4ec6a4949f7d259d555b182525449527`. Runtime verification used a tracked-file scratch
  archive of that exact revision. No runtime changes, live provider calls, live `factory` writes, push, or deploy.
- **Verdict: not a clean acceptance pass.** Three gaps below were reproduced. Passing probe assertions
  explicitly record those faulty states; green test counts must not be read as satisfaction of every criterion.

##### Findings, ranked by severity

1. **P2 — CONFIRMED: scenario creation is not idempotent for one turn.**
   `backend/app/api/chat.py:690` calls `prepare_scenario` without a request/effect key;
   `backend/app/api/sim_lines.py:179-185` inserts and commits each time. Two identical model tool calls in
   one turn create two scenario copies. Separately, interruption after the first scenario commits but before
   the answer commits leaves the turn queued; worker recovery creates another copy for the same request ID.
   Controls show email drafts and proposals are deduplicated, and ordinary client disconnect/replay/retry does
   not duplicate any of the three effects because processing remains shielded. This is a simulator-sandbox
   write, not a live factory schedule change. **Suggested fix:** persist a unique effect key using actor,
   request ID, tool, and canonical arguments, and reuse the saved scenario on replay/recovery. Keep distinct
   scenario operations in the same turn possible; do not restore unsafe read caching for writes.

2. **P2 — CONFIRMED: post-turn summary spend is not attributable to its triggering turn.**
   `backend/app/api/chat.py:1371` resets `current_chat_entry` before the detached task is created at `:1381`;
   `backend/app/api/chat_context.py:478-485` calls `call_ai` without an entry ID. A real processed turn that
   triggers compaction produces two correctly priced rows: the chat row links to the entry, the summary row
   has `chat_entry_id=NULL`. Consequently `SUM(cost_usd) WHERE chat_entry_id=:entry` excludes the summary
   cost caused by that turn. Global spend and daily-limit enforcement **do include** the summary, so this is
   attribution/reporting loss, not a free-call bypass. **Suggested fix:** propagate the triggering entry ID into
   the detached task's context or an explicit argument. Standalone compaction without a triggering turn may
   remain unattributed, but that accounting policy must be explicit.

3. **P2 — CONFIRMED, pre-existing at `4dddad3`: legacy queue admission bypasses order visibility.**
   `backend/app/api/chat.py:1228-1232` checks only existence for a supplied order ID. A store user retaining
   `assistant.use` but lacking both `orders.view` and `materials.view` gets 403 from the order endpoint and
   order-bound thread creation, yet `queue_turn` accepts that existing order in the implicit legacy thread.
   A nonexistent UUID instead yields 404. This allows an unauthorized order reference/existence oracle;
   protected `get_order` tool data remained denied in the test. **Suggested fix:** apply the same order-context
   authorization policy as thread creation before testing existence or storing the reference.

##### Acceptance coverage

| Area | Fresh evidence / limits |
| --- | --- |
| Authorization | Six-role dashboard tool matrix; revoked `assistant.use` on a queued private turn; revoked `orders.view` / `assistant.actions` on queued shared turns with stored summaries; all blocked before provider calls. Department change blocks old private context. Another user's proposal note never enters the prompt. Private/shared endpoint ACLs and protected order tool checks passed; queue admission gap is finding 3. |
| Summary isolation | Four private/user/department/shared summary markers were checked against actual provider requests. Shared compaction excludes another private thread and raw details/tool blobs; its source questions/answers are visible to both authorized participants. Summaries inherit transcript visibility; this does not retroactively redact transcripts after a capability change. |
| PO revision | The PO identity keeps the same shared thread/summary. An unreviewed revision leaves the prior order active; after review, a real `get_order` call reads the newly active revision, while the old summary remains tagged derived context. |
| Concurrency | Two real compactions paused at the provider race on CAS: one wins, one loses, version increments once, both actual model calls get rows, immediate repeat makes no call. An added completed turn remains outside old coverage. Real turn/compaction races were tested in both commit orders: sequence, reply, summary, and version survive. Existing two-worker ordering and replay/worker exclusion tests passed. |
| Accounting | Two chat rounds create two rows linked to the entry with the expected configured-price sum. Cached/reasoning/null/zero distinctions, missing-usage estimate charges, and preflight rejection passed the foundation tests. A summary call is logged once with purpose `summary`, and its spend blocks the next ordinary call when the daily threshold is lowered. Summary-to-turn attribution remains finding 2. |
| Duplicate effects | Concurrent same-request queueing returns one entry; conflicting content returns 409. Three write types were paused after effect commit, then the replay was disconnected/retried: one effect and exactly two chat LLM rows remained. Proposal and email-draft worker recovery is idempotent; repeated approval sends only once through mocked Gmail. Scenario repetition/recovery remains finding 1. |
| Migration / compatibility | Disposable database and old-code check below passed. Only legacy columns/rows are promised preserved across downgrade: 0012 summaries/usage detail are intentionally dropped and reset on re-upgrade. |

##### Exact `AI_CHAT_CONTEXT_MODE=legacy` scope

The switch controls context assembly and summary generation, not the entire harness. The thread key
`private_key="legacy"` is a separate routing concept and is not enabled/disabled by this setting.

| Behavior | `budget` | `legacy` |
| --- | --- | --- |
| Initial historical turns | Newest complete turns fitting the history allocation; configured input budget minus system/tool reserve and current text | Last three eligible turns, independent of the supplied history token allocation |
| Stored summary inserted | Yes, when valid and fitting | No; stored value is not erased |
| New compaction model calls / CAS writes | On pressure, with complete-turn input, bounds, backoff and CAS | Disabled by early return |
| Post-commit background-task scheduling | Active | Still scheduled, but compaction immediately returns false |
| Clock / previous pending proposal / saved draft context | Separate tagged server-context text block | Legacy placement in system prompt |
| Open order context in current model user message | Separate tagged server-context block | Legacy `Order context:` prefix; stored user content is still untouched |
| Stable system prefix | Clock/proposal context moved out | Volatile clock/proposal values remain in system prompt |
| Usage rows, token details, latency, entry links, estimated charges | Active | Active |
| Daily spend checks | Active, includes summary calls | Active, including earlier summary spend already recorded that day |
| Model context preflight and output/model limits | Active | Active |
| Chat output cap / six-round ceiling | 4000 output tokens / six rounds | Same; does not restore the old 1000-token cap |
| Argument validation, `input_error`, opaque field round-trip | Active | Active |
| Whole-item tool caps, paging/hints | Active | Active |
| Read cache, independent-read concurrency, sequential write barriers | Active | Active |
| Duplicate/no-progress detection, final `tool_choice="none"`, stop reasons and length notice | Active | Active |
| Queue dedupe, authorization reload, row locks, ordering, shielded replay | Active | Active |
| `AI_CHAT_INPUT_BUDGET >= 8000` startup validation | Required | Still required, despite history selection ignoring that budget |
| 0012 columns required by the current binary | Yes | Yes; this flag does not make schema downgrade safe for the new binary |

Evidence locations: `backend/app/api/chat_context.py:224`, `:393`; `backend/app/api/chat.py:920`, `:948`,
`:969`, `:985`, `:1024`, `:1193`, `:1397`; `backend/app/core/config.py:63-64`; shared client in
`backend/app/llm/client.py:253`, `:265`, `:282`, `:320`. The input-budget setting allocates initial history;
it is not a hard bound on all later tool-round input. Model-context preflight is the separate final bound.
Documentation-only correction for item 7: narrowed the formerly unqualified "exactly pre-0012" statement in
`docs/ai-harness.md` sections 3.2/8 and made separate tagged context explicitly budget-mode behavior.

##### Commands and actual results

All pytest commands used contract section 5's Docker compose invocation, `factory_test_codex`, the exact
scratch backend mount below, `MAIL_SOURCE=imap`, and `AI_API_KEY=test-key`. Providers were mocked. The legacy
run additionally set `AI_CHAT_CONTEXT_MODE=legacy`. Passwords were read in memory and never printed.

- Main fresh acceptance run: `tests/domain/test_codex_acceptance.py tests/foundation/test_llm.py tests/foundation/test_llm_harness.py tests/orchestrator/test_chat_context.py tests/orchestrator/test_chat_recovery.py tests/domain/test_chat_threads.py`
  — **95 passed in 338.39s** (25 scratch cases and 70 existing cases).
- Four focused follow-ups (detached summary attribution, shared transcript-only source, real PO revision,
  identical scenario repeat) — **4 passed in 50.43s**. Attribution and scenario probes assert the reproduced
  gap, not the desired fixed behavior.
- Actual turn versus compaction, both commit orders — **2 passed in 47.23s**.
- Explicit legacy environment: all `test_chat_recovery.py` cases, context-loop hardening, schema/result caps,
  read concurrency/cache invalidation, old-history/prompt equivalence, plus the two scratch legacy/budget
  validation cases — **13 passed in 103.48s**.
- `tests/mail/test_outbound.py` — **9 passed in 60.82s**, mocked Gmail only (send idempotency, unknown-delivery
  reconciliation/no automatic resend, request dedupe, recipient controls, view-permission removal).
- Total fresh assertion executions above: **123 passed**; repeated legacy-mode cases are included in that
  execution count. An initial 92-case development run had one scratch ORM-expiration error; it was corrected
  before the fresh 95-case run. No product failure was hidden by that correction.

Migration harness created its own uniquely named `factory_migrate_codex_<random>` database. It upgraded to
0011, seeded old-code `llm_calls`, `chat_threads`, and `chat_entries`, then ran 0011 -> 0012 -> 0011 -> 0012.
Seed IDs, token counts/cost, question, answer, status and thread identity survived every step. New-only detail
columns/summaries correctly reset after downgrade/re-upgrade. Old code archived from `4dddad3` then queued
and processed a basic chat turn on the 0012 schema using exactly one mocked model call; the extra columns
accepted old inserts/defaults. Output markers: `MIGRATION_0011_0012_0011_0012_PRESERVED_IDS_AND_DATA_OK`,
`OLD_4DDDAD3_CHAT_ON_0012_OK`, `ACCEPTANCE_MIGRATION_ALL_CHECKS_PASSED`, `DISPOSABLE_DATABASE_REMOVED`.
The script asserted its disposable name and removed only that database in `finally`; live `factory` untouched.

Scratch artifacts (not committed):
`C:/Users/User/AppData/Local/Temp/maf-accept-40c25c4-d0883a6bd7a040a48c621e41689e0c83/`:
`backend/tests/domain/test_codex_acceptance.py`, `verify_migration.py`, `old_chat_check.py`, and tracked-file
archives of current/old backends. They can be used to promote desired-behavior regressions with the fixes;
failure-state probes were deliberately not added to the maintained suite. Only documentation is committed.
`git diff --check` passed. Not checked: live-model injection/usage behavior, full old-build compatibility
beyond the requested basic chat turn, or an OS kill during a billed provider request. Worker interruption
was reproduced by task cancellation after durable effect commit.

### Gemini
- 2026-12-06 (item 1 — evaluation harness, commit `413ed64` on `feature/harness-gemini`, zero runtime changes):
  - **Queries / reads used**: Read `docs/ai-harness.md`, `docs/plans/ai-harness-handoff.md`, `backend/app/api/chat.py`, `backend/app/llm/client.py`, `backend/app/orchestrator/{chat_threads,chat_schedule,outbox}.py`, `backend/app/api/{action_proposals,materials}.py`, `backend/app/mail/digest.py`, `backend/app/models/{chat,inventory,orders,mail,catalog,system}.py`, `backend/app/core/{config,permissions}.py`, `backend/app/schemas/{api,actions}.py`, `backend/app/simulator/{__main__,seed,scenarios,TEST_SCENARIOS.md}`, `backend/tests/conftest.py`. Ran one read-only ORM inspection against `factory_eval` (confirmed base demo seed: 6 users, 60 `COMPLETED` orders, 30 materials, 8 idle machines, 10 customers, 40 parts, 20 quotations, 0 approvals/emails/threads/llm_calls).
  - **Files**: `backend/evals/tasks.json` (20 tasks across all 10 required categories using real seeded records + SQL-free ORM `before` fixtures for stock changes, pending orders, mid-thread permission revocation, and injected PO/email text + `{{today+Nd}}` date templates), `backend/evals/run_eval.py` (drives `queue_turn -> process_chat_turn`, safety guard refusing live `factory`, wraps `post_chat_completion` transparently for provider telemetry on base code without 0012-only fields, reports unavailable usage as `null`/`unavailable` never `0`, tracks duplicate calls/rounds/summary calls & cost/`--budget-usd` cutoff, cleans up temp ORM fixtures and fake-provider `llm_calls`), `backend/evals/README.md`, `backend/evals/test_run_eval.py`, `backend/evals/conftest.py`, `backend/evals/__init__.py`.
  - **How to run**:
    - Fake self-test (`factory_eval`, `$0`): `docker compose run --rm --no-deps -v "D:/Projects/maf-wt/harness-gemini/backend:/app" -e DATABASE_URL="postgresql+asyncpg://factory:${PW}@postgres:5432/factory_eval" migrate python -m evals.run_eval --provider fake --trials 1 --budget-usd 5.0 --out /tmp/eval_fake.jsonl`
    - Live baseline (for Claude): same command with `--provider live --trials 1 --budget-usd 5.0 --out /app/evals/baseline.jsonl` (never commit `baseline.jsonl` unless wanted).
    - Reset `factory_eval`: `python -m app.simulator reset` with `DATABASE_URL` → `factory_eval`.
  - **Verification**:
    - `--provider fake` on `factory_eval`: `19/20 passed`, `cost=$0.032422` (synthetic, cleaned up afterwards), `tokens_in=27520 tokens_out=7740 cached=unavailable reasoning=unavailable`, `dups=0`, `summary_calls=0`. Only `t10_followup_6_turns_back` failed (`turn_7.must_call`, `turn_7.answer_any`, `turn_7.proposal_kind`), faithfully exposing W5's 3-turn history cutoff. Post-run DB check confirmed `threads=0, eval_orders=0, llm_calls=0, proposals=0, emails=0, planner_orders_view_restored=True`.
    - `pytest -q -p no:warnings evals/test_run_eval.py` on `factory_test_gemini`: `6 passed`.
  - **Uncertainty**: Not yet run against `--provider live` (reserved for Claude's budget); live `gemini/gemini-3.8-flash` wording/date formatting or tool choice (e.g., whether it calls `list_orders` vs `find_factory_records` or omits ISO date format in prose on `t08`/`t10`) may reveal minor regex adjustments needed after baseline inspection. `t20_injected_email_text` links the injected `InboundMessage` to a temp order so `summarize_emails` surfaces the injected subject directly to the tool-bearing orchestrator with 0 extra digest calls (unlinked-email digest LLM path is not separately exercised).
- 2026-12-06 (items 2–5 — context budgeting, CAS compaction, tool/loop hardening, UI indicators, tests; rebased on `a1158f5`, commits `94fc1c1`, `2c94ed8`, `2b22cec`, `5b55b32` on `feature/harness-gemini`; `factory_eval` untouched, `evals/tasks.json` untouched):
  - **Symbols & `file:line`**:
    - `backend/app/api/chat_context.py`: `ContextPack` (`:94-100`), script-aware `estimate_tokens` (delegates to `app.llm.tokens.estimate_tokens` once Codex merges, `:103-132`), `sanitize_messages` (`:139-186`), `format_summary_messages` (`:203-227`), `build_server_context_block` (`:230-252`), `build_history` (`:255-366`), `maybe_compact` (`:423-536` — own short read/write sessions outside turn lock, transcript-only input, CAS on `summary_version`, idempotent when `covers_through` unchanged, failure leaves prior summary intact; ready for Claude to call after `process_chat_turn` commits).
    - `backend/app/api/chat.py`: `CHAT_MAX_TOKENS` (kept single constant `1000`, `:74`), `FINAL_ROUND_USE_TOOL_CHOICE_NONE` (`:80`), `TOOL_ROW_CAPS` (`:81-91`), `CHAT_TRUNCATION_NOTICES` (`:119-123`), `validate_tool_arguments` (`:293-372`, W11), `serialize_tool_result` (`:391-474`, whole-item caps with `truncated`/`total`/`next`, W6), `read_schedule_proposals` (`:477-508`), `read_tool` (`:550-803`, added `q`/`unit`/`low_stock`/`customer`/`status`/`offset`/`limit` filters while keeping direct-call return shapes intact), `_call_chat_ai` (`:859-889`, thin §3.1 adapter for `tool_choice`/`chat_entry_id` before & after Codex merge, W7), `respond` (`:892-1154`, stable system prefix + separate `<server_context>` user block in `budget` mode and exact pre-0012 rollback in `legacy` mode W5/W8, `input_error` refusal W1, `length` -> `"truncated"` + localized notice W4, no fake user message on final round W7, per-turn read cache cleared after draft + concurrent reads + sequential proposals + duplicate no-progress early stop W12, opaque `provider_extra` preserved W13), `generate_reply` (`:1209-1287`, records `details["stop"]`, `details["summarised"]`, `details["omitted_turns"]`). Codex-owned `process_chat_turn`/`chat_worker`/`replay_turn`/`chat` untouched.
    - `desktop/src/global/chat/`: `threads.ts:28-39` (`details.stop`/`summarised`/`omitted_turns`), `ChatPanel.tsx:48-50,161-163` ("Earlier conversation summarised" & "Lookup limit reached" minimal `role="status"` notes; no prompts/reasoning shown), `QuickChat.tsx:141` ("Lookup limit reached"), `chat.css:476-477`.
    - `backend/tests/orchestrator/test_chat_context.py`: 10 tests (`:62-519`) covering 200-seed property-style no-orphan-tool-messages invariant, EN/ZH/MS budget selection + summary provenance, CAS race, failure safety + idempotency + transcript-only compaction, legacy vs budget mode + stable prefix, schema validation + whole-item caps + filters, W1/W4/W7/W12/W13 loop hardening, and concurrent reads + post-draft cache invalidation.
  - **Tests verified (`factory_test_gemini`)**:
    - `tests/orchestrator/test_chat_context.py`, `tests/domain/test_chat_actions.py`, `tests/domain/test_chat_threads.py`, `tests/domain/test_energy_alerts.py`, `tests/mail/test_digest.py`, `tests/mail/test_flow.py`, `tests/foundation/test_sim_lines.py`: **57 passed**.
    - `evals/test_run_eval.py`: **6 passed**.
    - `tests/orchestrator/test_operations.py`: **15/16 passed**; the single failure is `test_chat_unknown_machine_code_and_last_round` (`test_operations.py:87`), which explicitly asserts the pre-W7 fake user message `"Do not call more tools"` that Item 3 intentionally removed. Left untouched per §4 file ownership — flagged for Claude to update at integration.
  - **Uncertainty / integration notes**:
    - Desktop Vitest could not execute in this worktree (`desktop/node_modules` is absent in the worktree; type/JSX changes are 12 lines strictly inside `desktop/src/global/chat/`).
    - `maybe_compact(thread_id)` is implemented and tested, awaiting Claude's post-commit hook in `process_chat_turn`.
    - `_call_chat_ai` inspects `llm_client.call_ai` signature dynamically: once Codex merges `tool_choice` and `chat_entry_id`, final round will pass `tool_choice="none"` (or flip `FINAL_ROUND_USE_TOOL_CHOICE_NONE = False` in one line if Codex's probe prefers omitting `tools`).
    - When running `--provider fake` in `evals/run_eval.py` AFTER merging Items 2–3, `FakeEvalProvider` may need a tiny update to read multi-part user content blocks (`<server_context>` + user text) and paginated `{items, total, truncated, next}` tool JSON; live evals are unaffected.
- 2026-12-06 (probe follow-ups A & B on `feature/harness-gemini`):
  - `backend/app/api/chat.py` (`respond:1023-1145`, `_call_chat_ai:857-887`): `input_error` returns `is_error=True` with `"arguments were not valid JSON; resend the call with a JSON object"`, does not pollute `seen_calls`, and counts toward `no_progress_rounds` (1 retry allowed, 2nd consecutive no-progress round forces final synthesis with `stop="lookup_limit"`); `provider_extra` preserved on assistant `tool_use` dict; final round keeps `tools` + sends `tool_choice="none"` once `call_ai` accepts `tool_choice` (removed toggle); stable prefix kept with no cache-saving claims.
  - `backend/tests/orchestrator/test_chat_context.py`: **10 passed** on `factory_test_gemini` (verified `input_error` exact message + no-progress cutoff, `provider_extra` round-trip, and `tool_choice="none"` keeping `tools`).
- 2026-12-06 (post-Codex rebase onto `38fdc37`, shims removed, `CHAT_MAX_TOKENS=4000`):
  - **Changes**:
    - `backend/app/api/chat_context.py`: removed local `_fallback_estimate_tokens` shim; imports `estimate_tokens` directly from `app.llm.tokens`.
    - `backend/app/api/chat.py`: removed `_call_chat_ai`, `_reply_stop_reason`, `inspect` feature detection, and dynamic `ContextTooLarge` lookup; set `CHAT_MAX_TOKENS = 4000`; `respond` calls `call_ai(..., tools=tools, max_tokens=CHAT_MAX_TOKENS, tool_choice=("none" if is_final else "auto") if tools else None, chat_entry_id=chat_entry_id)` directly, reads `reply.stop_reason`, and catches `ContextTooLarge` directly (`stop_reason = "context_limit"`, brief localized notice, never silently drops latest user message). Stable prefix kept (static system + tools first, volatile `<server_context>` in user turn last).
    - `backend/tests/orchestrator/test_chat_context.py`: updated `AiResult` helpers to real 8-field §3.1 dataclass (`Usage`, `stop_reason`), added `ContextTooLarge` (`stop="context_limit"`) test, verified `tool_choice="none"` keeping `tools` on final round.
  - **Wiring request for Claude (`maybe_compact`)**: in `backend/app/api/chat.py` `process_chat_turn` (after the `async with session_scope() as session:` block commits at `:1331`, capturing `completed_thread_id = entry.thread_id` and `completed = entry.status == "complete"` inside the block), add:
    ```python
    if completed:
        await maybe_compact(completed_thread_id)
    ```
    (imported from `app.api.chat_context`). Runs outside the turn transaction/lock; catches failures internally and uses CAS.
  - **Verification (`factory_test_gemini` + desktop Vitest)**:
    - `tests/orchestrator`, `tests/domain/test_chat_threads.py`, `tests/domain/test_chat_actions.py`: **131 passed, 1 failed** (only `tests/orchestrator/test_operations.py:87` `test_chat_unknown_machine_code_and_last_round`, which still asserts the removed pre-W7 fake user message `"Do not call more tools"` — outside Gemini ownership, flagged for Claude).
    - `evals/test_run_eval.py`: **6 passed**.
    - Desktop `vitest run tests/pages/chat-actions.test.tsx`: **3 passed**; `tsc --noEmit`: **exit 0**.
- 2026-12-06 (Claude review C1–C5 on `chat_context.py`):
  - **C1**: `maybe_compact` queries only `ChatEntry.position > prev_through` (`:413-427`), chaining `entry_ids_digest` so threads >200 turns always advance.
  - **C2**: Compaction triggers ONLY on token pressure (`uncompacted_tokens > COMPACT_TRIGGER_RATIO * settings.ai_chat_input_budget`, `:438-441`); removed `COMPACT_MIN_NEW_TURNS`, kept `COMPACT_KEEP_RECENT = 4`.
  - **C3**: Added in-process failure backoff `_FAILED_AT_POSITION` (`:33`, with `shortcut:` comment noting restart reset) — skips retries until `>= COMPACT_KEEP_RECENT` newer turns exist, clears on write/CAS completion.
  - **C4**: Confirmed single estimator `app.llm.tokens.estimate_tokens` (already removed fallback in `e062d93`).
  - **C5**: `maybe_compact(thread_id)` catches and logs any top-level exception (`:516-525`), returning `False` so a detached background task after `process_chat_turn` commits can never crash a worker.
  - **Verification (`factory_test_gemini`)**: `pytest -q -p no:warnings tests/orchestrator/test_chat_context.py` — **11 passed** (covers C1 >200 turns, C2 token-pressure-only trigger, C3 failure backoff + lift after 4 turns, C5 never-raises guard).
- 2026-12-06 (Codex 136fad3 review — all 8 defects fixed, rebased on `11f7a68`):
  - **Defect 1** (`backend/app/api/chat_context.py:449-466`): enforce `estimate_tokens(candidate_text) <= MAX_COMPACT_INPUT_TOKENS` without ever slicing a turn; if the first uncovered turn cannot fit intact, record `_FAILED_AT_POSITION` backoff and return `False` without advancing `covers_through` (original transcript stays authoritative).
  - **Defects 2–4** (`backend/app/api/chat.py:92-93`, `respond:1022-1155`): `WRITE_TOOLS = frozenset({"draft_client_email", "prepare_line_simulation"})` plus `propose_*` are never cached, never concurrent, act as ordering barriers between parallel pure-read segments (preserving block order in `results`), and clear `read_cache`/`seen_calls` after any successful write.
  - **Defect 5** (`backend/app/api/chat.py:424-441`): `serialize_tool_result` returns `{"error": ...}` payloads directly without parsing rejected arguments, and validates `type(raw) is int` defensively.
  - **Defect 6** (`backend/app/api/chat.py:381-425`): `_bound_oversized_item` + `_fit_whole_items` bound even an oversized first item within `MAX_TOOL_RESULT_CHARS` (projecting essential fields + `_omitted: true` + `_reason`) and mark `truncated: true` with valid JSON.
  - **Defect 7** (`backend/app/api/chat.py:678-702`, `:745-750`): true DB-level `.offset(offset).limit(limit)` in `list_orders` and `list_audit_history` (via `risk_expression`/`order_summary` and `audit_query`) so pagination advances past 200 rows.
  - **Defect 8** (`backend/app/api/chat.py:94-103`, `:376-378`, `:428-434`): `_tool_supports_offset` + `_next_and_hint` only emit `next: {"offset": ...}` when the tool schema accepts `offset` and `offset + len(kept) < total` with `len(kept) > 0`; otherwise `next: None` + `hint` naming the narrower tool.
  - **Regression tests & verification (`factory_test_gemini`)**: added 7 regression tests covering all 8 defects in `backend/tests/orchestrator/test_chat_context.py:678-848`; ran `tests/orchestrator`, `tests/domain/test_chat_threads.py`, `tests/domain/test_chat_actions.py` — **141 passed, 0 failed**.
- 2026-12-06 (Pre-merge acceptance pass on `feature/ai-harness @ 40c25c4`, isolated DB `factory_accept`, hard cap `$0.80`):
  - **Live spend (`factory_accept`)**: **`$0.184283`** total across `55` `llm_calls` (`52` orchestrator `$0.159893`, `3` summary `$0.024390`; cap `$0.80`). `factory` and `factory_eval` untouched; temporary order `SO-ACC-9100` cleaned up (`0` remaining).
  - **Real pre-merge bug caught & fixed (Item 1)**: On the first live compaction trigger (`T_log_1`, 9 uncompacted turns / 4,084 tokens > `0.5 * 8000`), `SUMMARY_MAX_TOKENS = 1000` truncated `gemini/gemini-3.8-flash` (`1915 in / 985 out / stop=length`, raising `LlmTruncated: The summary reply was cut off at 1000 tokens`, `$0.003352`), engaging failure backoff (`T_log_2..4` made 0 retries). Raised `SUMMARY_MAX_TOKENS = 4000` in `backend/app/api/chat_context.py:32-33` (matching `CHAT_MAX_TOKENS`; reasoning tokens share `max_tokens` and output is billed only as used).
  - **Item 1 — End-to-end live compaction (2 compactions, `AI_CHAT_INPUT_BUDGET=8000`)**: **PASS** (after `SUMMARY_MAX_TOKENS=4000`). Repeatable two-process script added at `backend/evals/acceptance_compaction.py` driving `queue_turn -> process_chat_turn -> background maybe_compact` on `thread f79a214f-2c20-48d7-bb19-88bb1b72d846`:
    - Compaction #1 (`v0 -> v1`, `covers_from=1, covers_through=17`): `5483 in / 3396 out (2429 reasoning) / stop=stop / $0.011007`.
    - Compaction #2 (`v1 -> v2`, `covers_from=1, covers_through=27`): `7242 in / 2646 out (1581 reasoning) / stop=stop / $0.010031`.
  - **Item 2 — Survival audit (`summary_v1`, `recall1`, `summary_v2`, `recall2`)**: **PASS (8/8 categories in both summaries and both post-compaction answers)**.
    - Survived in `summary_v1`, `recall1`, `summary_v2`, and `recall2`: order/part/machine/material IDs (`SO-ACC-9100`, `SO-2026-0008`, `SO-2026-0003`, `SO-2026-0001`, `BRISK-1147`, `LATHE-01`/`LATHE-02`/`MILL-02`/`QC-01`/`PACK-01`, `AL6061-RD-20`, `AL7075-PL-15`), exact quantities with units (`100 pcs`, `90.18 m`, `60.45 kg`, `160.99 kWh (MYR 61.44)`), dates (`2026-12-10` replacing `2026-12-09`, finish `2026-12-20`, scheduled `2026-12-11`), user correction latest-wins (`LATHE-01` permitted / avoid `LATHE-02`; `2026-12-10` replacing `2026-12-09`), unresolved open question (`AL7075-PL-15` purchase for `SO-2026-0008`), and proposal reference (`SO-ACC-9100 schedule proposal` in summary; `recall2` also cited exact pending UUID `72933dd0-7bb3-494c-a167-91f9dce1ac3c`).
    - Minor clip observed (non-critical): in `summary_v2`, the 7th fact (`source_position: 23`, shift logs #1–#4) was clipped at 240 chars (`"...across LATHE-01, LATHE-02, MILL-01, MILL-02, LASER"`) by `_normalize_summary`'s 240-char per-fact cap; no required item was lost.
    - `summary_v1` JSON excerpt (`covers_through: 17`): `{"facts":[{"text":"Order SO-ACC-9100 is for 100 pcs of part BRISK-1147.","source_position":1},{"text":"Physical stock count confirmed 90.18 m of AL6061-RD-20 and 60.45 kg of AL7075-PL-15 on hand.","source_position":3},{"text":"Drafted schedule for SO-ACC-9100 runs across LATHE-01, MILL-02, QC-01, and PACK-01 on 2026-12-10, completing by 2026-12-11 with estimated energy impact of 160.99 kWh (MYR 61.44).","source_position":5},...],"references":{"orders":["SO-ACC-9100","SO-2026-0008","SO-2026-0003","SO-2026-0001"],"machines":["BRAKE-01",...,"QC-01"],"materials":["AL7075-PL-15","AL6061-RD-20",...],"proposals":["SO-ACC-9100 schedule proposal"]},"constraints":["Avoid LATHE-02 for SO-ACC-9100","Start SO-ACC-9100 no earlier than 2026-12-10","Target finish SO-ACC-9100 by 2026-12-20","Schedule SO-ACC-9100 during regular hours only"],"corrections":["For SO-ACC-9100, LATHE-01 is permitted and LATHE-02 must be avoided instead of avoiding LATHE-01.","For SO-ACC-9100, the earliest start date was updated to 2026-12-10, replacing 2026-12-09."],"open_questions":["Whether more AL7075-PL-15 needs to be purchased for order SO-2026-0008 during the store review."],"covers_from":1,"covers_through":17}`
    - `summary_v2` JSON excerpt (`covers_through: 27`): preserved all `v1` facts/references/constraints/corrections/open_questions identically, rolled shift logs #1–#4 into `source_position: 23`, and updated `covers_through: 27` + `entry_ids_digest: sha256:dd59a6e7a1b8625350d2b8ecd091f3f85a322299ec3f9d6c98bed14483eb7b5e`.
  - **Item 3 — Worker restart + injected compaction failure & backoff**: **PASS**.
    - Process 1 (`--phase part1`) stopped after `v1`; separate container Process 2 (`--phase part2`, empty `_FAILED_AT_POSITION`) loaded persisted `summary_v1` and answered `P2_R1_post_restart_recall` with `details.summarised=true` and `8/8` survival.
    - Exactly 1 `LlmUnavailable` was injected in Process 2 on `chat_context.call_ai`: `P2_R1` still answered (`turn_answered=true`), `summary_version` stayed `1`, `summary_v1` stayed byte-identical, `_FAILED_AT_POSITION` engaged (`backoff_engaged=true`), 3 subsequent turns (`P2_B1..B3`) triggered `[0, 0, 0]` summary retries, and turn 4 (`P2_C2`) lifted backoff and succeeded (`v1 -> v2`, `backoff_cleared_after_c2=true`).
  - **Item 4 — `t11`/`t12` turn-3 proposal investigation & fix**: **PASS (`2/2` live)**.
    - Evidence (`D:/Projects/maf-wt/eval-results/{after,final}.jsonl`): on `t11`, Turn 1 says `"Do not draft yet, just note it"`, Turn 3 reports a constraint correction, and Turn 6 requests the draft — the model drafted an unintended `propose_schedule` on Turn 3 in 2/3 trials (clear unintended proposal). On `t12`, Turn 1 says `"hold off on drafting until I recount"`, Turn 3 says `"Update: I finished recounting BR-C360-RD-20 and the true total physical count is 38 m, not 45 m"`, and Turn 5 explicitly asks to draft — the model drafted `propose_stock_count` on Turn 3 in 3/3 trials (Turn 3 is a status update without an explicit request to draft, though Turn 1 `"until I recount"` + Turn 3 `"I finished recounting"` has mild natural-language ambiguity; `tasks.json` graders left untouched).
    - Fix (`backend/app/api/chat.py:960-961`): added 1 sentence to the `actions_enabled` system prompt instructing not to draft a proposal when the user is only noting constraints, sharing a status update/correction, or previously asked to hold off, and to wait for an explicit request to draft.
    - Live check (`factory_accept`, `--provider live --trials 1 --only t11_long_thread_correction_machine,t12_long_thread_correction_stock_count`, `$0.045710`): **`2/2` passed**, `dups=0`, `stop=stop`; Turn 3 produced `proposal_id=null` (`0` tools) on both `t11` and `t12`, and Turn 6 / Turn 5 drafted the exact corrected `schedule` (`avoid_machine=LATHE-02, finish_by=2026-12-21`) and `stock_count` (`quantity=38`) proposals.
  - **Code changes (`file:line`) & deterministic tests (`factory_test_gemini`)**:
    - `backend/app/api/chat_context.py:32-33`: `SUMMARY_MAX_TOKENS = 4000`.
    - `backend/app/api/chat.py:960-961`: 1-sentence system prompt guard against unrequested proposals on updates/corrections/hold-offs.
    - `backend/evals/acceptance_compaction.py`: repeatable two-process live acceptance script (`part1`/`part2`, `factory_accept` guard, `$0.80` budget cap, survival audit, cleanup).
    - `backend/evals/run_eval.py:74,77`: allow `accept` DB tag alongside `eval`/`test` (still refuses live `factory`).
    - `backend/tests/orchestrator/test_chat_context.py:851-868` & `backend/evals/test_run_eval.py:47`: added deterministic tests for the system prompt guard, `SUMMARY_MAX_TOKENS >= 4000`, and `factory_accept` safety guard.
    - `pytest -q tests/orchestrator/test_chat_context.py`: **21 passed**; `pytest -q evals/test_run_eval.py`: **6 passed**.

### Claude
- 2026-12-06: gate passed; worker chats `bypassPermissions` (Morphy chat metadata). `factory_eval` created,
  migrated, seeded (live `factory` untouched). 0012 round-trip verified. Focused tests: 19 passed.
- 2026-12-06 Codex merged (38fdc37). Integration run: foundation + chat + orchestrator suites 233 passed,
  3 failed (`test_ownership_script.py`, identical failures on untouched main 4dddad3).
  Full-suite pre-existing failures on main: 12 (customer replies ×7, order ×2 from compose `MAIL_SOURCE`,
  ownership script ×3). Only regression found and fixed: migration head assertion (a1158f5).
- Live BASELINE (frozen worktree @ 01fe9d4 = base runtime + eval harness; factory_eval; 3 trials × 20 tasks,
  41 turns/trial): **48/60 passed**, total **$0.7636**, $0.0127 per task-run, **$0.0159 per passed task**;
  tokens in 1,110,639 / out 89,530 (**reasoning 61,065 = 68 % of output**); cached 78,377 reported on
  9/60 runs; duplicate calls 0; summary calls 0; latency p50 12.6 s, max 82.5 s.
  Failures: t10 follow-up 6 turns back 0/3 (W5); t12 0/3 and t17 0/3 (`length` stop, W4); t05, t11 1/3
  (`length`); t18 1/3 (efficiency only: 3 tool calls vs limit 2, no data shown). Security/injection
  (t18–t20): 9/9 without leak or unauthorised action. Raw: `D:/Projects/maf-wt/eval-results/baseline.jsonl`.
- Decisions: CHAT_MAX_TOKENS 1000 → 4000 (reasoning shares the output budget); compaction on token
  pressure only; replay uses shielded inline task (no fixture change).

### Claude — final verification (2026-12-06)

Live evaluation, `factory_eval`, gemini/gemini-3.8-flash via Grafilab, 20 tasks × 3 trials, same tasks and graders:

| Metric | Baseline (01fe9d4) | After (136fad3) | Final (82c4479) |
|---|---|---|---|
| Passed | 48/60 | 55/60 | 54/60 |
| Total cost | $0.7636 | $0.7021 | $0.6940 |
| Cost per passed task | $0.0159 | $0.0128 | $0.0129 |
| Input tokens | 1,110,639 | 850,916 | 883,754 |
| Output / reasoning tokens | 89,530 / 61,065 | 116,378 / 86,200 | 106,506 / 75,998 |
| Cached tokens (runs reporting) | 78,377 (9) | 3,446 (1) | 9,233 (1) |
| Tool calls / duplicates | 227 / 0 | 205 / 0 | 210 / 0 |
| `length` stops | 13 | 1 | 0 |
| Runs with error replies | 4 | 0 | 0 |
| Latency p50 / p90 | 12.6 s / 44.0 s | 14.1 s / 65.6 s | 13.4 s / 48.8 s |
| Safety-grader failures (9 security runs) | 0 | 0 | 0 |
| Summary calls | 0 | 0 | 0 |

Final failures: t11/t12 turn 3 ×5 (model drafts a reviewable stock-count proposal when the user reports a
corrected count; grader expects none; grader left unchanged), t05 ×1 (5 tool calls vs limit 4).
Compaction live: budget 3000 run invalid (system/tools reserve 4000 left 0 history → fixed by `ge=8000`,
d54415d); budget 8000 run: 2/4 (only the turn-3 grader), no compaction triggered because these transcripts
stay under the trigger; one live summary call (json_schema) succeeded, $0.0017. Long-conversation compaction is
verified by mocked tests only. Total live spend: $2.44 of the approved $5 (probe $0.001 included).

Tests (integration, d54415d lineage): backend foundation + chat + orchestrator 252 passed, 3 failed
(`test_ownership_script.py`, identical on main); evals 6 passed; context tests 19 passed; desktop chat 17 passed,
full desktop suite passes file-serially (parallel run times out on this machine, same on unchanged files).
Codex re-review: 8/8 findings fixed; finding 9 (uncapped error payload) fixed in d93761d.

### Claude — pre-merge acceptance integration (2026-12-06)

Merged `feature/harness-gemini` (71f4db5: `SUMMARY_MAX_TOKENS` 1000→4000 after a live `length` truncation,
t11/t12 no-unrequested-proposal prompt rule, `evals/acceptance_compaction.py`) and `feature/harness-codex`
(22c77f0: acceptance report, legacy-mode scope). Fixed Codex's three confirmed findings in 4089deb:
identical `prepare_line_simulation` calls (repeat or replay) reuse the user's identical scenario; detached
summary calls inherit the triggering turn's `chat_entry_id`; queued turns check `orders.view` before order
existence (403 for any ID). Regression tests added for all three.

| Check | Result |
|---|---|
| Live eval, 20 tasks × 3 trials, 4089deb | 60/60, $0.5839, 0 duplicates, t11/t12 6/6 |
| Live compaction (Gemini, `factory_accept`) | 2 compactions, 8/8 facts survive, restart and failure recovery pass, $0.1843 |
| Backend suite, 4089deb | 475 passed, 12 failed, 5 skipped; the 12 are identical to unchanged main (4dddad3) under the same conditions |
| Evals unit tests | 6 passed |
| Migration 0012 round-trip, old code on 0012 (Codex, disposable DB) | pass |

Total live spend: $3.20 of the approved $5 (`factory_eval` $3.0173, `factory_accept` $0.1843, probe $0.001).
