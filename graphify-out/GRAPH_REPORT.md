# Graph Report - Multi-AgentFactory  (2026-12-06)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 4702 nodes · 15008 edges · 225 communities (151 shown, 51 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 598 edges (avg confidence: 0.89)
- Token cost: 156,165 input · 3,197 output

## Graph Freshness
- Built from commit: `e70c594b`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Frontend API Data Types
- API Contract Types
- Desktop API Client & Live Events
- AI Client & Cost Limits
- Notifications & Agent Badges
- Assistant Feed & Chat Markdown
- Attention & Customer Replies API
- Message Broker & Usage Monitoring
- Isometric Figure Options
- Map Scene Motion
- Master Data Management
- Auth & Health Endpoints
- Database Base & Catalog Models
- Simulator & Demo POs
- LLM Call Tracking & Evals
- Email Intake & PDF Text
- Floor Layout API
- Delivery Confidence Estimation
- Isometric Drawing Kit
- Lathe Geometry Rendering
- Machine Energy Monitoring
- Peak Tariff Planning
- Chat Panel State Store
- Chat Actions Tests
- Agent Huddle Views
- Document Field Extraction
- PLC Demo Setup & Modbus
- Demo Floor Events
- Machine Replans & Notifications
- Agent Messages & Figure UI
- Order Events & Orders API
- Chat Reply Generation
- Agent Map Geometry
- Machine Monitoring Sources
- Approvals Page & Mocks
- Demo Scenarios Seeding
- Architecture Contracts & Guides
- Material Holds & Purchasing
- Agent Messages API
- Performance & Dashboard Audit
- Agent Map View
- Chat Threads API
- Core Models & Permissions Tests
- PLC Adapter Persistence
- Floor Editor Model
- Orchestrator & Real Data Tests
- Planning Service
- Chat Context Compaction
- App Settings & Policies
- Line Simulator API
- Dialogs & Line Simulator Page
- Action Proposals
- Chat Turns & App Bootstrap
- Schedule Calendar View
- Materials Inventory API
- TypeScript Config
- Planning Energy Costs
- Outbound Email Delivery
- Order Workflow Tests
- Line Simulation Engine
- Approvals Inbox
- AI Harness Budget Design
- Working Calendar Windows
- Gmail OAuth & Mail Models
- Worker Entrypoints & Outbox
- Compaction Acceptance Checks
- Planning Tests
- Desktop E2E Test Helpers
- Backend Service Stack
- Gmail API Endpoints
- Test PO Generation
- Customer Replies Tests
- Isometric Tube Geometry
- Line Simulator Model
- Line Canvas Interactions
- Inbox Digest & Urgent Alerts
- Google OAuth & Encryption
- OpenPLC Demo Channels
- Isometric Figure Drawing
- Customer Drafts & Replies
- Desktop UI Features
- Dashboard KPIs & Charts
- Quotations API
- Desktop Dev Dependencies
- Attention List & Briefing
- Huddle Orchestration
- Agent Map Mocks
- Time Picker Component
- Order Intake & Gmail Sync
- Settings & Scenario Checks
- Backend Libraries & Gmail Setup
- Floor Layout Editing
- PLC Build & Packaging
- Huddle Tests
- Line Simulator Panels
- Agent Map Burst Benchmark
- App Config & Router Discovery
- Desktop Runtime Dependencies
- Stock Movement Form
- Tooltip Layer
- Electron TypeScript Config
- Machine Maintenance Repair Estimates
- Quality Inspection Plans
- WebSocket Live Queue
- Line Canvas Camera Controls
- Ownership Script Tests
- Lathe Geometry Helpers
- Assessment and Handoff Findings
- Email HTML Content Parsing
- Floor Editor UI Review
- Live Animation Hooks
- Line Simulator Playback
- Runtime Agent Services
- Desktop npm Scripts
- WebGL Camera Shaders
- Shared WebGL Shaders
- Path Ownership Checker
- Package Manifest Metadata
- Durian Mascot Animation
- UI Screenshot Capture
- Google Mail Loopback Tests
- Chat Stop Reason Handling
- Electron Main Process
- Core Domain Capabilities
- Team Ownership Areas
- Desktop Theme Tokens
- Line Simulator Mocks
- PLC Test Inputs
- Camera Performance Benchmark
- UI Review Script
- Factory Test Scenarios
- Fake WebSocket Test Double
- E2E Test Runner
- Alembic Migration Environment
- Chat Threads Migration
- Desktop Installer Packaging
- Mascot Blink Sprite
- Mascot Down Gaze Sprite
- Mascot Idle Sprite
- Mascot Left Gaze Sprite
- Mascot Nod Sprite
- Mascot Right Gaze Sprite
- Mascot Up Gaze Sprite
- Isometric Rendering Kit
- Department Permissions Migration
- Gmail Migration
- XLSX to CSV Converter
- Controls UI Review
- Integration Candidate Script
- Database Backup Script
- Floor Layout Migration
- Desktop HTML Entry
- Agent Map Reference
- Factory Floor Reference
- Desktop Workflow Plan
- Isometric Figure Plan
- Desktop Integration Assumptions
- Figure Integration Requests
- PLC Channel Mapping
- Desktop Dev Script
- Standard PO Fixture
- Landscape PO Fixture
- Two-Column PO Fixture
- Small-Form PO Fixture
- Commercial PO Fixture
- Supplier-Copy PO Fixture
- Two-Page PO Fixture
- Scanned PO Fixture
- Cancelled Order Fixtures
- Completed Order Fixtures
- In-Production Order Fixtures
- Plan Review Fixtures
- Schedule Locking Fixtures
- Restored Stock Fixtures
- Material Timeout Fixtures
- Chat Server Context Separation
- OpenPLC Test Provisioning
- Chat Evaluation Harness
- Orchestrator Integration Tests
- jsdom Dependency
- Testing Library DOM
- Foundation Plan
- Domain Agent Plan
- Orchestrator Plan
- Domain Integration Requests
- Electron E2E Tests
- Spreadsheet PO Fixture
- Testing Library User Event
- Node Type Definitions
- TypeScript Dependency
- Vite Dependency
- Multi-Agent Development Orchestration
- Overlap Check Script
- Ownership Check Script
- Restore Script
- Demo Floor Modbus Config
- PLC Fixture Modbus Config
- Manual Post-Deploy Checks
- Tool Read Caching and Write Ordering
- Preserved Harness Safeguards
- Unverified AI Price Cache
- Factory Backend Service

## God Nodes (most connected - your core abstractions)
1. `useText()` - 176 edges
2. `User` - 131 edges
3. `auth_headers()` - 113 edges
4. `session_scope()` - 108 edges
5. `apiFetch()` - 105 edges
6. `write_audit()` - 101 edges
7. `Order` - 100 edges
8. `Machine` - 76 edges
9. `ScheduleSlot` - 67 edges
10. `TableBase` - 65 edges

## Surprising Connections (you probably didn't know these)
- `P2: queue admission bypasses order visibility (existence oracle)` --references--> `queue_turn()`  [EXTRACTED]
  docs/plans/ai-harness-handoff.md → backend/app/api/chat.py
- `P2: scenario creation not idempotent per turn` --references--> `prepare_scenario()`  [EXTRACTED]
  docs/plans/ai-harness-handoff.md → backend/app/api/sim_lines.py
- `W10 Row lock held across provider calls` --references--> `process_chat_turn()`  [EXTRACTED]
  docs/plans/ai-harness-handoff.md → backend/app/api/chat.py
- `call_ai caller preflight audit` --references--> `call_ai()`  [EXTRACTED]
  docs/plans/ai-harness-handoff.md → backend/app/llm/client.py
- `W1 Malformed tool-call JSON executes as {}` --references--> `call_ai()`  [EXTRACTED]
  docs/plans/ai-harness-handoff.md → backend/app/llm/client.py

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Consistent editable floor session** — docs_floor_editor_draft_lifecycle, docs_floor_editor_undo_redo_history, docs_floor_editor_transactional_layout_save, docs_floor_editor_machine_identity_and_placement [EXTRACTED 1.00]
- **Prepared, verified and reversible demo telemetry switch** — plc_demo_floor_readme_prepare, plc_demo_floor_readme_probe, plc_demo_floor_readme_enable, plc_demo_floor_readme_local_machine_mapping, plc_demo_floor_readme_rollback [EXTRACTED 1.00]
- **Chat turn pipeline (chat -> queue_turn -> process_chat_turn -> generate_reply -> respond -> call_ai)** — backend_app_api_chat_chat, backend_app_api_chat_queue_turn, backend_app_api_chat_process_chat_turn, backend_app_api_chat_generate_reply, backend_app_api_chat_respond, backend_app_llm_client_call_ai [EXTRACTED 1.00]
- **Tool loop safeguards** — docs_ai_harness_input_error_guard, docs_ai_harness_tool_result_caps, docs_ai_harness_read_cache_write_barriers, docs_ai_harness_forced_final_round, docs_ai_harness_stop_reasons [EXTRACTED 1.00]
- **Thread summary compaction safety** — docs_ai_harness_summary_cas_write, docs_ai_harness_transcript_only_summary, docs_ai_harness_token_pressure_compaction, docs_plans_ai_harness_handoff_compaction_failure_backoff, docs_ai_harness_summary_is_data_not_authorization [INFERRED 0.85]

## Communities (225 total, 51 thin omitted)

### Community 0 - "Frontend API Data Types"
Cohesion: 0.04
Nodes (125): apiFetch(), AssignableRole, CustomerOut, DeliveryConfidence, ExtractedFieldOut, FieldCorrection, HuddleOut, OrderState (+117 more)

### Community 1 - "API Contract Types"
Cohesion: 0.03
Nodes (115): ApiError, ActionCode, ActionOut, ApprovalDecisionIn, BlockerCode, BlockerOut, BomLineOut, ChartSeries (+107 more)

### Community 2 - "Desktop API Client & Live Events"
Cohesion: 0.03
Nodes (101): answerFromMock(), API_BASE_URL, ApiFetchOptions, connectionListeners, connectSocket(), disconnectLiveEvents(), dispatchLiveEvent(), fileUrl() (+93 more)

### Community 3 - "AI Client & Cost Limits"
Cohesion: 0.05
Nodes (87): Agent, AiResult, call_ai(), check_daily_limit(), _content_part(), ContextTooLarge, daily_limit_usd(), DailyCostLimitReached (+79 more)

### Community 4 - "Notifications & Agent Badges"
Cohesion: 0.05
Nodes (66): AttentionItem, KpiTile, LocalizedMessage, NoticeTemplates, NotificationOut, StageKey, TimelineEntry, AGENT_LABELS (+58 more)

### Community 5 - "Assistant Feed & Chat Markdown"
Cohesion: 0.05
Nodes (73): LiveEvent, MachineStatus, ActionableNotification, isActionableNotification(), useAssistantNotifications(), Block, ChatMarkdown(), MACHINE_STATUSES (+65 more)

### Community 6 - "Attention & Customer Replies API"
Cohesion: 0.04
Nodes (75): alias, attention(), AsyncSession, get, The "needs attention" list shown on the dashboard. Read-only, no AI calls., handle_reply(), list_replies(), AsyncSession (+67 more)

### Community 7 - "Message Broker & Usage Monitoring"
Cohesion: 0.05
Nodes (61): UsageTotals, Delivery, InMemoryBroker, RabbitBroker, Brokers: RabbitBroker (aio-pika) for real use, InMemoryBroker for tests.…, Consume forever. prefetch=1 gives one-at-a-time processing (used by the…, Test broker. Records every publish; delivers to registered consumers when…, A received message, independent of the broker. (+53 more)

### Community 8 - "Isometric Figure Options"
Cohesion: 0.05
Nodes (76): strip(), Camera, ExtrudeOptions, Faded, FadeLineStyle, FigureOptions, FitOptions, LineStyle (+68 more)

### Community 9 - "Map Scene Motion"
Cohesion: 0.07
Nodes (56): activateOnKey(), kindFor(), compareDepth(), useFigureFrames(), useMotionVisibility(), depthOf(), clearParcel(), MapArt (+48 more)

### Community 10 - "Master Data Management"
Cohesion: 0.09
Nodes (72): changed_values(), commit_or_conflict(), create_customer(), create_holiday(), create_machine(), create_part(), create_row(), create_shift() (+64 more)

### Community 11 - "Auth & Health Endpoints"
Cohesion: 0.06
Nodes (69): health(), login(), me(), AsyncSession, get, post, Request, recent_failures() (+61 more)

### Community 12 - "Database Base & Catalog Models"
Cohesion: 0.08
Nodes (55): The order agent's side of a huddle: who the customer is and what the order is…, Base, Declarative base with the columns every table shares., Abstract base: UUID primary key plus created/updated timestamps (UTC)., TableBase, BomLine, Material, Part (+47 more)

### Community 13 - "Simulator & Demo POs"
Cohesion: 0.06
Nodes (56): main(), Simulator commands. python -m app.simulator seed [--reset] [--scenarios] create…, One event loop for both steps: the database engine is tied to the loop that…, seed_command(), _classic_table(), _compact(), demo_extraction(), DemoPurchaseOrder (+48 more)

### Community 14 - "LLM Call Tracking & Evals"
Cohesion: 0.07
Nodes (50): For workers: commit on success, roll back on error., session_scope(), LlmCall, One row per AI call, for cost tracking and the daily limit., Per-task isolated ChatThread and fixture cleanup in finally, run_eval refuses live factory database, app.simulator reset (APP_MODE=demo re-seed), canonical_args() (+42 more)

### Community 15 - "Email Intake & PDF Text"
Cohesion: 0.07
Nodes (55): pdf_text(), The PDF's own text layer, keeping the column layout. Empty for scans or…, address_of(), Attachment, EmailMetadata, known_sender(), Path, Share document storage and received-event delivery between IMAP and upload. (+47 more)

### Community 16 - "Floor Layout API"
Cohesion: 0.07
Nodes (54): async_sessionmaker, get_layout(), get, put, One atomic, revision-checked write boundary for the complete floor draft., save_layout(), get_session_factory(), AsyncSession (+46 more)

### Community 17 - "Delivery Confidence Estimation"
Cohesion: 0.10
Nodes (57): add_samples(), Calendar, Confidence, confidence_for(), count_matches(), date_at(), finished_jobs(), general_hours() (+49 more)

### Community 18 - "Isometric Drawing Kit"
Cohesion: 0.06
Nodes (55): attrs(), axesAt(), axisVector(), AZIMUTH, cameraOf(), circleRing(), convexHull(), cylinder() (+47 more)

### Community 19 - "Lathe Geometry Rendering"
Cohesion: 0.10
Nodes (55): add3(), angleToward(), arcPoints(), bandOf(), BANDS, chains(), circleOf(), cross3() (+47 more)

### Community 20 - "Machine Energy Monitoring"
Cohesion: 0.09
Nodes (55): add_span(), continuous(), daily_energy(), DayEnergy, energy_alerts(), idle_alert(), kwh(), money() (+47 more)

### Community 21 - "Peak Tariff Planning"
Cohesion: 0.08
Nodes (38): heavy_peak_blocks(), placements_in_peak(), date, Machine, Peak windows for each heavy machine, used as extra blocked time for the…, Moving work out of peak only helps when peak exists and costs more., Tariff, Candidate (+30 more)

### Community 22 - "Chat Panel State Store"
Cohesion: 0.06
Nodes (36): ASSISTANT_MIN_HEIGHT, ASSISTANT_MIN_WIDTH, AssistantBounds, AssistantMode, AssistantPreset, ChatPanelState, clampBounds(), clampDockWidth() (+28 more)

### Community 23 - "Chat Actions Tests"
Cohesion: 0.06
Nodes (45): project_event(), `capabilities` is the viewer's current grant set; None means the department…, Machine, AsyncSession, wipe_all_tables(), auth_headers(), ask(), decide() (+37 more)

### Community 24 - "Agent Huddle Views"
Cohesion: 0.10
Nodes (45): facts_text(), give_view(), order_numbers(), UUID, Shared by the agents that take part in a huddle: turn their facts into a short…, expire_periodically(), handle(), huddle_view() (+37 more)

### Community 25 - "Document Field Extraction"
Cohesion: 0.08
Nodes (51): cached_extraction(), check_against_document(), check_email_conflicts(), compact(), demo_data_path(), earlier_extraction(), extract_document(), ExtractionModel (+43 more)

### Community 26 - "PLC Demo Setup & Modbus"
Cohesion: 0.08
Nodes (38): configure(), probe(), Path, Prepare and switch only the eight seeded demo machines to PLC telemetry., SavedMachine, advance_counter(), Mutate a locked slot baseline; return (changed, warning). Undercount beats…, main() (+30 more)

### Community 27 - "Demo Floor Events"
Cohesion: 0.08
Nodes (44): emitMockEvent(), FloorMachine, FloorOut, LiveEventDataMap, MachineOverview, useRole(), actions, active (+36 more)

### Community 28 - "Machine Replans & Notifications"
Cohesion: 0.11
Nodes (49): Active users who have the capability. Notification fan-out passes…, users_with(), AsyncSession, datetime, release_order_resources(), advance(), apply_options(), enqueue() (+41 more)

### Community 29 - "Agent Messages & Figure UI"
Cohesion: 0.07
Nodes (37): AgentMessageOut, AgentSummary, JobRef, messageSentence(), Inspector(), Select, MapAgent, Drawer() (+29 more)

### Community 30 - "Order Events & Orders API"
Cohesion: 0.11
Nodes (49): flush_events(), AsyncSession, UUID, Persist order events with the originating mutation and deliver after commit., stage_event(), cancel_order(), CancelIn, confirm_fields() (+41 more)

### Community 31 - "Chat Reply Generation"
Cohesion: 0.08
Nodes (45): can_review(), Who may draft, see, or decide a proposal of this kind., _bound_oversized_item(), _canonical_tool_args(), _fit_whole_items(), generate_reply(), _next_and_hint(), Validate tool arguments against a JSON-schema subset (types, required, bounds,… (+37 more)

### Community 32 - "Agent Map Geometry"
Cohesion: 0.10
Nodes (45): BaySpec, createMapArt(), bin(), desk(), ducts(), screen(), segment(), spurArt() (+37 more)

### Community 33 - "Machine Monitoring Sources"
Cohesion: 0.09
Nodes (42): apply_reading(), close_breakdowns(), expected_end(), jobs_for(), MachineDataSource, ManualSource, minutes_behind(), OpcUaSource (+34 more)

### Community 34 - "Approvals Page & Mocks"
Cohesion: 0.08
Nodes (31): registerMock(), ApprovalPack, ApprovalSummary, ChartOut, machines, ApprovalsPage(), sortApprovals(), ChatProposals() (+23 more)

### Community 35 - "Demo Scenarios Seeding"
Cohesion: 0.11
Nodes (41): Material reservation and purchasing agent., write_attachment(), Order, add_scenarios(), _approvals(), _approve_and_reply(), Context, _decide() (+33 more)

### Community 36 - "Architecture Contracts & Guides"
Cohesion: 0.04
Nodes (47): Auto-discovered desktop routes, Auto-discovered global panels, One approval commitment workflow, Role-based business access, Shared repository contract, Shared REST and event contracts, Temporary inventory holds, Validated idempotent messaging (+39 more)

### Community 37 - "Material Holds & Purchasing"
Cohesion: 0.15
Nodes (42): active_holds(), balances(), check_and_hold(), confirm_holds(), create_purchase_requests(), expire_holds(), Forecast, huddle_facts() (+34 more)

### Community 38 - "Agent Messages API"
Cohesion: 0.09
Nodes (39): agent(), agent_catalog(), agent_messages(), agents(), message_page(), messages_for(), order_messages(), get (+31 more)

### Community 39 - "Performance & Dashboard Audit"
Cohesion: 0.09
Nodes (38): Agent Summary Aggregate Queries, Performance Benchmarks and Repeat Checks, Shared Floor/Agent Camera Motion Geometry, Performance Verification, Fast-Anything Profiling Observations, floor-editor.md Reference, React.lazy On-Demand Page Loading, Dashboard Recharts Suite (GET /dashboard/charts/{name}) (+30 more)

### Community 40 - "Agent Map View"
Cohesion: 0.09
Nodes (37): AgentMessageEventData, AgentName, HealthOut, AgentMap(), seek(), clockLabel(), emptyMessages, emptySummaries (+29 more)

### Community 41 - "Chat Threads API"
Cohesion: 0.11
Nodes (41): describe_proposal(), queue_turn(), create_thread(), EntryOut, list_threads(), MessagePage, messages(), BaseModel (+33 more)

### Community 42 - "Core Models & Permissions Tests"
Cohesion: 0.10
Nodes (36): AsyncEngine, get_engine(), Approval, PlanOption, AuditLog, WorkflowRun, OrderFacts, MaterialStatusOut (+28 more)

### Community 43 - "PLC Adapter Persistence"
Cohesion: 0.15
Nodes (35): handle(), Adapter, alert(), PLC poll persistence, using monitoring job selection and the shared…, stage(), telemetry(), PlcSettings, BaseSettings (+27 more)

### Community 44 - "Floor Editor Model"
Cohesion: 0.13
Nodes (33): FloorCatalogItem, FloorDocument, FloorLayout, GridPlacement, LayoutDecor, LayoutMachine, Action, cellSize (+25 more)

### Community 45 - "Orchestrator & Real Data Tests"
Cohesion: 0.10
Nodes (30): confidence_for_option(), Confidence for one plan option of an order, against the customer's due date., main(), Durable factory workflow coordination., booked_jobs(), build_factory(), calibration(), load_stream() (+22 more)

### Community 46 - "Planning Service"
Cohesion: 0.16
Nodes (35): overlaps(), handle(), cached_task(), clear_proposals(), explanation_parts(), explanation_text(), late_job_needs_decision(), load_scenario() (+27 more)

### Community 47 - "Chat Context Compaction"
Cohesion: 0.10
Nodes (34): _bound_str_list(), build_history(), build_server_context_block(), _compact_thread(), ContextPack, format_summary_messages(), is_valid_summary(), maybe_compact() (+26 more)

### Community 48 - "App Settings & Policies"
Cohesion: 0.12
Nodes (30): approval_policy(), effective_settings(), AsyncSession, get, patch, post, Wipes every table and loads the demo data again, like `python -m app.simulator…, Env defaults, overridden by rows in app_settings. Agents should read thresholds… (+22 more)

### Community 49 - "Line Simulator API"
Cohesion: 0.12
Nodes (31): read_tool(), create_line(), delete_line(), design_json(), get_line(), list_lines(), _pick(), prepare_scenario() (+23 more)

### Community 50 - "Dialogs & Line Simulator Page"
Cohesion: 0.08
Nodes (22): Dialog(), Drawer(), useEscapeAndFocus(), Confirm, Dot, PALETTE, SPEEDS, Tab (+14 more)

### Community 51 - "Action Proposals"
Cohesion: 0.13
Nodes (28): apply_proposal(), by_code(), check_kind(), decide(), draft(), get_proposal(), list_proposals(), machine_baseline() (+20 more)

### Community 52 - "Chat Turns & App Bootstrap"
Cohesion: 0.12
Nodes (29): chat(), chat_frame(), process_chat_turn(), post, Request, A locked queued turn is reclaimed automatically if its worker stops before…, replay_turn(), REST routers. Add a module with a `router = APIRouter(...)`; app.main picks it… (+21 more)

### Community 53 - "Schedule Calendar View"
Cohesion: 0.15
Nodes (25): MachineOut, ScheduleOut, addDays(), Booking, bookingLabels, calendarDayFormatter(), collectBookings(), dayInZone() (+17 more)

### Community 54 - "Materials Inventory API"
Cohesion: 0.16
Nodes (29): add_movement(), consume_holds(), cycle_count(), get_material(), list_holds(), list_materials(), lock_material(), material_rows() (+21 more)

### Community 55 - "TypeScript Config"
Cohesion: 0.07
Nodes (29): compilerOptions, allowJs, checkJs, esModuleInterop, isolatedModules, jsx, lib, module (+21 more)

### Community 56 - "Planning Energy Costs"
Cohesion: 0.16
Nodes (27): energy_use(), EnergyUse, UUID, ZoneInfo, Electricity cost of planned machine time, using the peak and off-peak tariff…, kWh and cost of running these (machine id, start, end) slots. None when energy…, at(), energy_settings() (+19 more)

### Community 57 - "Outbound Email Delivery"
Cohesion: 0.15
Nodes (25): signature_ok(), address(), body_for(), draft_email(), linked_inbound(), At-most-once automatic delivery: an uncertain outcome is reconciled, never…, reconcile_unknown(), validate_email() (+17 more)

### Community 58 - "Order Workflow Tests"
Cohesion: 0.27
Nodes (28): handle(), tick(), QC is a physical department outside the app (migration 0009): finishing the…, test_order_completes_without_qc(), answer(), decision(), event(), extraction() (+20 more)

### Community 59 - "Line Simulation Engine"
Cohesion: 0.12
Nodes (24): addWorkingTime(), BlockKind, canLink(), EventQueue, fillPeriods(), hasLoop(), JobResult, LineLink (+16 more)

### Community 60 - "Approvals Inbox"
Cohesion: 0.15
Nodes (26): ApprovalDecisionIn, material_statuses(), Fresh page-sized inventory projection: a fixed number of queries, including…, as_dict(), allowed(), approval_query(), compare_quote(), decide() (+18 more)

### Community 61 - "AI Harness Budget Design"
Cohesion: 0.08
Nodes (27): --budget-usd spend cap, 20 eval tasks across 10 categories, AI_CHAT_INPUT_BUDGET setting (24000 default), Application-managed summaries (no native compaction in Grafilab), Budget context mode (newest complete turns within AI_CHAT_INPUT_BUDGET), AI_CHAT_CONTEXT_MODE=legacy rollback, gemini/gemini-3.8-flash via Grafilab, llm_calls 0012 accounting columns (+19 more)

### Community 62 - "Working Calendar Windows"
Cohesion: 0.14
Nodes (18): calendar(), cut(), in_shift(), merge(), date, datetime, time, Window (+10 more)

### Community 63 - "Gmail OAuth & Mail Models"
Cohesion: 0.17
Nodes (20): complete(), disconnect(), lock_mailbox(), Backend-held PKCE, with an Electron-owned IPv4 loopback callback., MailConnection, MailOAuthState, Shared Gmail mailbox, durable OAuth state and mail delivery records., connection() (+12 more)

### Community 64 - "Worker Entrypoints & Outbox"
Cohesion: 0.15
Nodes (17): main(), chat_worker(), setup_logging(), lifespan(), FastAPI app. Every module in app/api/ that defines `router` is included…, main(), poll(), drain_events() (+9 more)

### Community 65 - "Compaction Acceptance Checks"
Cohesion: 0.18
Nodes (23): Tests use this to install an InMemoryBroker., set_broker(), check_budget(), check_survival(), cleanup_acceptance_order(), ensure_acceptance_db(), main(), Any (+15 more)

### Community 66 - "Planning Tests"
Cohesion: 0.24
Nodes (23): ScheduleSlot, ReplanForMachinePayload, capacity(), make_order(), fixture, test_plan_options_get_a_confidence(), at(), late_job_setup() (+15 more)

### Community 67 - "Desktop E2E Test Helpers"
Cohesion: 0.20
Nodes (20): api(), API_BASE_URL, apiToken(), ApprovalSummary, bringOrderToApproval(), launchDesktop(), logIn(), logInAsManager() (+12 more)

### Community 68 - "Backend Service Stack"
Cohesion: 0.15
Nodes (23): SQLAlchemy Async, asyncpg and Alembic Database Stack, Maintenance Agent Worker Service, Monitoring Agent Worker Service, Order Agent Worker Service, FastAPI Backend API Service, Scheduled Postgres and Documents Backup Service, GreenMail Standalone Test Mail Server, Alembic Migrate Tool Service (+15 more)

### Community 69 - "Gmail API Endpoints"
Cohesion: 0.21
Nodes (21): connection_json(), create_draft(), email_attachment(), email_detail(), emails(), google_complete(), google_disconnect(), google_start() (+13 more)

### Community 70 - "Test PO Generation"
Cohesion: 0.17
Nodes (22): build_test_files(), _demo(), _lathe_only_parts(), Line, date, Decimal, Part, Path (+14 more)

### Community 71 - "Customer Replies Tests"
Cohesion: 0.25
Nodes (18): count(), handle(), Mailbox, poll(), Customer replies to counter-offers become replies, not new orders. Fake AI only., Serves the same email under two UIDs, like test_order.Mailbox., reply_email(), test_ai_failure_leaves_the_reply_unread() (+10 more)

### Community 72 - "Isometric Tube Geometry"
Cohesion: 0.16
Nodes (19): coil(), depthOf(), dotGrid(), fitProjection(), iso(), pathOf(), pointsAt(), sideRing() (+11 more)

### Community 73 - "Line Simulator Model"
Cohesion: 0.17
Nodes (20): LineBlock, machineTypeInfo, normalizeMachineType(), onPointerMove(), BLOCK_HEIGHT, BLOCK_WIDTH, CANVAS_HEIGHT, CANVAS_WIDTH (+12 more)

### Community 74 - "Line Canvas Interactions"
Cohesion: 0.13
Nodes (19): MachineState, Gesture, LineCanvas(), deleteItem(), onKeyDown(), onPointerUp(), targetAt(), linkPath() (+11 more)

### Community 75 - "Inbox Digest & Urgent Alerts"
Cohesion: 0.18
Nodes (19): clean_snippet(), notify_urgent_order(), notify_urgent_unlinked_email(), AsyncSession, date, datetime, Token-efficient email digest and zero-token urgent PO detection. Design: -…, Zero-token alert for urgent inbox emails that did not create an order. (+11 more)

### Community 76 - "Google OAuth & Encryption"
Cohesion: 0.21
Nodes (18): authenticated(), cipher(), decrypt(), encrypt(), GoogleError, http_client(), mailbox_problem(), oauth_configured() (+10 more)

### Community 77 - "OpenPLC Demo Channels"
Cohesion: 0.16
Nodes (21): PLC demo setup service, BRAKE-01 demo channel, Connect OpenPLC to Factory Commit, Editable OpenPLC Editor project, Eight Machine Demo, PLC telemetry enable command, LASER-01 demo channel, LATHE-01 demo channel (+13 more)

### Community 78 - "Isometric Figure Drawing"
Cohesion: 0.13
Nodes (15): Flat, KeyMark, LegendKey, LineTone, SolidPaths, Tone, Dots(), IsoFigureProps (+7 more)

### Community 79 - "Customer Drafts & Replies"
Cohesion: 0.16
Nodes (18): close_order(), draft_customer_reply(), AsyncSession, UUID, Draft customer wording around facts computed from the selected option., capture(), mentions(), Decimal (+10 more)

### Community 80 - "Desktop UI Features"
Cohesion: 0.11
Nodes (20): Demo Simulator Runner Service, Dashboards and chart table views, Desktop page workflows, Global chat notifications and refresh, Keyboard and reduced-motion support, Role-filtered navigation, Shared UI building blocks, Transient delivery cart (+12 more)

### Community 81 - "Dashboard KPIs & Charts"
Cohesion: 0.26
Nodes (19): average(), chart(), completed(), corrections(), decision_times(), group_points(), kpi_tiles(), kpis() (+11 more)

### Community 82 - "Quotations API"
Cohesion: 0.22
Nodes (18): flush_or_conflict(), check_date(), create_quotation(), edit_quotation(), get_quotation(), list_quotations(), AsyncSession, get (+10 more)

### Community 83 - "Desktop Dev Dependencies"
Cohesion: 0.11
Nodes (19): devDependencies, electron, electron-builder, @playwright/test, @testing-library/jest-dom, @testing-library/react, @types/react, @types/react-dom (+11 more)

### Community 84 - "Attention List & Briefing"
Cohesion: 0.22
Nodes (16): digest_notification_body(), attention_items(), briefing_text(), item(), local_day(), The "needs attention" list and the morning briefing. Built from database…, Once a day, from BRIEFING_HOUR local time, tell managers and planners what…, send_morning_briefing() (+8 more)

### Community 85 - "Huddle Orchestration"
Cohesion: 0.20
Nodes (17): Huddle, A short meeting of the agents about one problem that hits several orders…, ask_agents(), decide(), localize_views(), matching_translation(), maybe_start(), option_line() (+9 more)

### Community 86 - "Agent Map Mocks"
Cohesion: 0.17
Nodes (13): __answerFromMockForTests, demoAgents, demoInProgress(), demoMessageLog(), agentMapInitialView, demoHuddle(), installAgentMocks(), parents (+5 more)

### Community 87 - "Time Picker Component"
Cohesion: 0.16
Nodes (13): isTime(), numbers, pad(), Part, TimePicker(), choosePart(), close(), commit() (+5 more)

### Community 88 - "Order Intake & Gmail Sync"
Cohesion: 0.26
Nodes (15): AsyncClient, Purchase order intake, field extraction, and customer drafts., poll_once(), client(), install_inbound(), message(), pdf(), test_bad_signature_skipped_once() (+7 more)

### Community 89 - "Settings & Scenario Checks"
Cohesion: 0.20
Nodes (15): get_settings(), Lets code write `settings.x` while keeping construction lazy (so tests can set…, _SettingsProxy, test_unpriced_model_is_refused(), test_demo_reset_endpoint_is_admin_only_and_reseeds(), check_decisions_replan_and_field_check(), check_every_scenario_reaches_its_state(), check_materials_machines_quality_and_quotes() (+7 more)

### Community 90 - "Backend Libraries & Gmail Setup"
Cohesion: 0.16
Nodes (16): aio-pika Async RabbitMQ Client, PyJWT, Passlib and Bcrypt Authentication Libraries, Cryptography Library (Fernet Encryption), Document and Report Processing Libraries, FastAPI and Uvicorn Web Stack, Backend Python Requirements Manifest, Google OR-Tools Optimization Library, PyModbus Industrial Protocol Client (+8 more)

### Community 91 - "Floor Layout Editing"
Cohesion: 0.20
Nodes (16): Admin-only layout editing, Floor and machine API compatibility, Floor layout PostgreSQL acceptance checks, Floor editor browser acceptance checks, Saved floor decor catalog, Derived initial floor layout, Floor-edit draft lifecycle, Validated floor resizing (+8 more)

### Community 92 - "PLC Build & Packaging"
Cohesion: 0.14
Nodes (14): dir, modbus, project, result, source, {values}, Demo floor headless build and packaging, Runtime v4 program bundle (+6 more)

### Community 93 - "Huddle Tests"
Cohesion: 0.30
Nodes (16): advance(), answer_views(), breakdown_hitting(), latest_huddle(), pick_reply(), Agent huddle: agents meet when one machine problem hits several orders. Fake AI…, Run the speaking agents on their huddle_view tasks, each with a fake AI view., test_agent_view_falls_back_to_facts_when_ai_fails() (+8 more)

### Community 94 - "Line Simulator Panels"
Cohesion: 0.17
Nodes (12): DesignProblem, formatDuration(), formatSimTime(), LineJob, MACHINE_TYPES, SimulationResult, removeBlock(), updateBlock() (+4 more)

### Community 95 - "Agent Map Burst Benchmark"
Cohesion: 0.13
Nodes (12): args, browserVersion, desktopDir, durationMs, percentile(), port, results, runScenario() (+4 more)

### Community 96 - "App Config & Router Discovery"
Cohesion: 0.14
Nodes (10): APIRouter, BaseSettings, model_validator, Production refuses to start with the example secrets; demo mode only warns., Settings, discover_routers(), test_production_refuses_placeholder_secrets(), parametrize (+2 more)

### Community 97 - "Desktop Runtime Dependencies"
Cohesion: 0.13
Nodes (15): dependencies, react, react-dom, react-is, react-router-dom, recharts, @tanstack/react-query, zustand (+7 more)

### Community 98 - "Stock Movement Form"
Cohesion: 0.29
Nodes (11): MaterialOut, MovementType, MOVEMENT_LABELS, MovementDraft, signedQuantity(), toMovementRequest(), validateMovement(), EMPTY_DRAFT (+3 more)

### Community 99 - "Tooltip Layer"
Cohesion: 0.28
Nodes (13): Hint, TooltipLayer(), clearTimers(), detachDescription(), hide(), onFocusIn(), onFocusOut(), onKeyDown() (+5 more)

### Community 100 - "Electron TypeScript Config"
Cohesion: 0.14
Nodes (13): compilerOptions, esModuleInterop, module, moduleResolution, outDir, rootDir, skipLibCheck, strict (+5 more)

### Community 101 - "Machine Maintenance Repair Estimates"
Cohesion: 0.27
Nodes (10): Publish a machine availability change once per maintenance record and window.…, scan(), expected_end(), datetime, How long an open breakdown will probably last, from the machine's own past…, Average length of each machine's finished breakdowns of at least `min_minutes`,…, A whole number of typical repairs after the start, the first one still ahead of…, typical_repair_hours() (+2 more)

### Community 102 - "Quality Inspection Plans"
Cohesion: 0.33
Nodes (10): create_plan(), get_plan(), get_records(), huddle_facts(), Create and verify production inspections., Per order: inspections failed on it, and failures on the same parts in the last…, verify(), get (+2 more)

### Community 103 - "WebSocket Live Queue"
Cohesion: 0.27
Nodes (10): expose_desktop_url(), subscribe(), websocket(), capabilities_for(), AsyncSession, decode_access_token(), Raises jwt.PyJWTError when the token is invalid or expired., parametrize (+2 more)

### Community 104 - "Line Canvas Camera Controls"
Cohesion: 0.26
Nodes (9): clampZoom(), fitView(), useLineCamera(), change(), onKeyDown(), onPointerEnd(), onPointerMove(), zoom() (+1 more)

### Community 105 - "Ownership Script Tests"
Cohesion: 0.44
Nodes (10): commit_file(), git(), make_repo(), CompletedProcess, Path, The ownership checker catches files outside a person's paths and files changed…, run_checker(), test_check_fails_for_file_outside_owned_paths() (+2 more)

### Community 106 - "Lathe Geometry Helpers"
Cohesion: 0.40
Nodes (11): arcOf(), bandOfProfile(), bandsOf(), disc(), groupsOf(), lathe(), ringBand(), rodOut() (+3 more)

### Community 107 - "Assessment and Handoff Findings"
Cohesion: 0.39
Nodes (9): Agent Map Message-Burst Rendering Cost, Multi-AgentFactory Assessment and Handoff Record, GET /api/floor N+1 Query and Advisory Lock Contention, Factory Floor Refresh-Trigger Amplification and Query Key Mismatch, Missing Live-Client and Floor Refetch Regression Coverage, Multi-Agent Path Ownership Model, Disconnected and Stale Data UX Gap, Untracked Literal Tilde Directory Repo Hygiene Issue (+1 more)

### Community 108 - "Email HTML Content Parsing"
Cohesion: 0.24
Nodes (5): html_body(), plain_html(), PlainText, MIME is untrusted data. No HTML execution or filename-based type trust., HTMLParser

### Community 109 - "Floor Editor UI Review"
Cohesion: 0.24
Nodes (5): cell(), clickCell(), errors, mouseCell(), output

### Community 110 - "Live Animation Hooks"
Cohesion: 0.31
Nodes (8): asksForStillness(), follow(), spring, Stage(), useEased(), useInView(), useLoop(), useStillness()

### Community 111 - "Line Simulator Playback"
Cohesion: 0.27
Nodes (8): queueAt(), stateAt(), countUpTo(), LineSimulatorPage(), addBlock(), changeDesign(), loadDesign(), stopPlayback()

### Community 112 - "Runtime Agent Services"
Cohesion: 0.22
Nodes (9): Material Agent Worker Service, Planning Agent Worker Service, Demo Mode Data Simulator, Line Simulator (Desktop Engine), Material Agent, Orchestrator Agent, Runtime Agent Hierarchy and Ownership Table, Planning Agent (+1 more)

### Community 113 - "Desktop npm Scripts"
Cohesion: 0.22
Nodes (9): scripts, build, dev, dev:web, dist, e2e, test, test:watch (+1 more)

### Community 114 - "WebGL Camera Shaders"
Cohesion: 0.25
Nodes (4): burst(), GLSL_ISO, GLSL_TURN, smooth()

### Community 115 - "Shared WebGL Shaders"
Cohesion: 0.25
Nodes (4): burst(), GLSL_ISO, GLSL_TURN, smooth()

### Community 116 - "Path Ownership Checker"
Cohesion: 0.50
Nodes (8): changed_files(), command_check(), command_overlap(), command_owner(), entry_matches(), load_rules(), main(), owners_of()

### Community 117 - "Package Manifest Metadata"
Cohesion: 0.29
Nodes (6): description, main, name, private, type, version

### Community 118 - "Durian Mascot Animation"
Cohesion: 0.33
Nodes (3): DurianPrincess(), move(), resetPose()

### Community 120 - "Google Mail Loopback Tests"
Cohesion: 0.29
Nodes (5): assert, { connectGoogleMail, cancelGoogleMail }, { createServer }, { randomBytes }, { test, afterEach }

### Community 121 - "Chat Stop Reason Handling"
Cohesion: 0.29
Nodes (7): Forced final round with tool_choice none on repeated calls / no progress, Production llm_calls evidence (19% answers stopped at length), Recorded stop reasons (stop, truncated, lookup_limit, context_limit, access), CHAT_MAX_TOKENS 1000 -> 4000, W12 No duplicate/no-progress detection or stop reason, W4 Chat length stop unhandled (19% truncated), W7 Final round sends tools; server text as user role

### Community 122 - "Electron Main Process"
Cohesion: 0.53
Nodes (4): readSecureStore(), registerIpc(), RENDERER_DIR, SECURE_STORE_FILE()

### Community 123 - "Core Domain Capabilities"
Cohesion: 0.33
Nodes (6): CP-SAT planning, Domain agent implementation, Material movement ledger, Order intake and extraction, Read-only what-if planning, Transactional schedule locking

### Community 124 - "Team Ownership Areas"
Cohesion: 0.33
Nodes (6): P1 foundation and integration, P2 domain agent ownership, P3 orchestration and shop-floor ownership, P4 desktop pages ownership, P5 isometric figures ownership, Repository ownership manifest

### Community 125 - "Desktop Theme Tokens"
Cohesion: 0.60
Nodes (5): Dark theme, Shared desktop design tokens, Layout, spacing and typography tokens, Default light theme, Machine-status theme palettes

### Community 126 - "Line Simulator Mocks"
Cohesion: 0.40
Nodes (5): LineDesign, find(), lines, SimLineOut, SimLineSummary

### Community 127 - "PLC Test Inputs"
Cohesion: 0.40
Nodes (5): cleanup(), init(), Test-only local inputs: presence of /var/run/runtime/fault-N sets %IX0.N. This…, stop_loop(), update_inputs()

### Community 129 - "UI Review Script"
Cohesion: 0.50
Nodes (4): errors, inspect(), out, shot()

### Community 130 - "Factory Test Scenarios"
Cohesion: 0.50
Nodes (4): Factory test scenarios, Fourteen staged test orders, Generated purchase order layouts, Machine outage scenarios

### Community 132 - "E2E Test Runner"
Cohesion: 0.40
Nodes (4): desktopModules, e2eDirectory, playwrightCli, result

### Community 135 - "Desktop Installer Packaging"
Cohesion: 0.50
Nodes (4): Build-time server address, DMG and AppImage packaging, Factory Commit installers, NSIS Windows installer

### Community 136 - "Mascot Blink Sprite"
Cohesion: 0.67
Nodes (4): Global Chat Animated Mascot UI Asset, Blinking Closed-Eyes Expression State, Durian Chat Mascot Character, Durian Mascot Blink Sprite (blink.png)

### Community 137 - "Mascot Down Gaze Sprite"
Cohesion: 0.67
Nodes (4): Downward Gaze Pose (Oversized Oval Eyes with Low Pie-Slice Pupils), Spiky Green Durian Mascot (Brown Stem, Mint Blush Cheeks, Smile, Small Feet), Desktop Global Chat Directional Mascot UI Sprite Asset, Durian Mascot Downward-Gaze Sprite (down.png)

### Community 138 - "Mascot Idle Sprite"
Cohesion: 0.50
Nodes (4): Desktop Global Chat Mascot Default UI Asset, Spiky Green Durian Character (Brown Stem, Pie-Cut Oval Eyes, Mint Blush Cheeks, Smile, Stubby Feet), Durian Mascot Idle Sprite (idle.png), Idle Sprite State (Upright, Neutral Resting Smile, Attentive Open Eyes)

### Community 139 - "Mascot Left Gaze Sprite"
Cohesion: 0.67
Nodes (4): Global Chat Mascot UI Sprite Asset, Spiky Green Durian Mascot Character, Leftward Eye-Gaze Pose State, Left-Looking Durian Mascot Sprite (left.png)

### Community 140 - "Mascot Nod Sprite"
Cohesion: 0.83
Nodes (4): Global Chat Acknowledgment Sprite State, Spiky Green Durian Mascot, Smiling Downward-Gazing Nod Pose, Nod Sprite Asset (nod.png)

### Community 141 - "Mascot Right Gaze Sprite"
Cohesion: 0.67
Nodes (4): Global Chat Directional Mascot UI Sprite Asset, Spiky Green Durian Mascot Character (cartoon green spiky fruit body, brown top-left stem, bold dark-green outline, smiling mouth, pale mint blush cheeks, two small feet), Rightward Gaze Pose (large vertical oval eyes with dark pie-cut pupils shifted right, friendly smile), Global Chat Mascot Right-Looking Sprite (right.png)

### Community 142 - "Mascot Up Gaze Sprite"
Cohesion: 0.50
Nodes (4): Global Chat Mascot UI Asset, Durian Mascot Sprite (Up Gaze), Upward Gaze Sprite Pose, Spiky Green Durian Cartoon Character Design

### Community 143 - "Isometric Rendering Kit"
Cohesion: 0.50
Nodes (4): Isometric projection renderer, React drawing components, Vendored Anatomy kit, Visibility-aware live hooks

### Community 146 - "XLSX to CSV Converter"
Cohesion: 0.67
Nodes (3): col_index(), main(), Convert every sheet of an xlsx to CSV using only the standard library.

### Community 148 - "Integration Candidate Script"
Cohesion: 0.67
Nodes (3): candidate(), Candidate shared-owner changes, applied ONLY inside a disposable validation…, replace()

### Community 149 - "Database Backup Script"
Cohesion: 0.83
Nodes (3): fail(), backup.sh script, take_backup()

### Community 157 - "Desktop HTML Entry"
Cohesion: 0.67
Nodes (3): Content Security Policy, Desktop HTML entry point, React root mount

### Community 159 - "Agent Map Reference"
Cohesion: 0.67
Nodes (3): Agent map reference screenshot, Isometric agent control room, Quiet figure framing

### Community 160 - "Factory Floor Reference"
Cohesion: 0.67
Nodes (3): Factory floor reference screenshot, Isometric production hall, Quiet machine interaction framing

### Community 161 - "Desktop Workflow Plan"
Cohesion: 0.67
Nodes (3): Auto-discovered typed pages, Dashboard contract names, Desktop workflow implementation plan

### Community 162 - "Isometric Figure Plan"
Cohesion: 0.67
Nodes (3): Figure verification matrix, Isometric figure implementation plan, Reusable machine and station geometry

### Community 164 - "Desktop Integration Assumptions"
Cohesion: 0.67
Nodes (3): Desktop integration assumptions, Plain-text chat tool protocol, Shared dashboard chart names

### Community 165 - "Figure Integration Requests"
Cohesion: 0.67
Nodes (3): Authoritative agent activity gap, Explicit material issue destination, Isometric figure integration requests

### Community 166 - "PLC Channel Mapping"
Cohesion: 0.67
Nodes (3): Configured PLC channel 0, Configured PLC channel 1, Configured PLC machine-channel mapping

### Community 184 - "Chat Server Context Separation"
Cohesion: 0.67
Nodes (3): Prompt caching is not memory, Tagged <server_context> block separate from user text, W8 Server context mixed into user text / volatile system prompt

## Knowledge Gaps
- **484 isolated node(s):** `DataTableProps`, `MiniGanttProps`, `Tab`, `CapabilityRow`, `Tab` (+479 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1272 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **51 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `User` connect `Master Data Management` to `Attention & Customer Replies API`, `Message Broker & Usage Monitoring`, `Auth & Health Endpoints`, `Database Base & Catalog Models`, `LLM Call Tracking & Evals`, `Email Intake & PDF Text`, `Floor Layout API`, `Chat Actions Tests`, `Machine Replans & Notifications`, `Order Events & Orders API`, `Chat Reply Generation`, `Demo Scenarios Seeding`, `Agent Messages API`, `Chat Threads API`, `App Settings & Policies`, `Line Simulator API`, `Action Proposals`, `Chat Turns & App Bootstrap`, `Materials Inventory API`, `Approvals Inbox`, `Gmail OAuth & Mail Models`, `Compaction Acceptance Checks`, `Quotations API`, `WebSocket Live Queue`?**
  _High betweenness centrality (0.023) - this node is a cross-community bridge._
- **Why does `useText()` connect `Frontend API Data Types` to `API Contract Types`, `Desktop API Client & Live Events`, `Notifications & Agent Badges`, `Assistant Feed & Chat Markdown`, `Map Scene Motion`, `Chat Panel State Store`, `Demo Floor Events`, `Agent Messages & Figure UI`, `Approvals Page & Mocks`, `Agent Map View`, `Floor Editor Model`, `Dialogs & Line Simulator Page`, `Schedule Calendar View`, `Line Canvas Interactions`, `Time Picker Component`, `Line Simulator Panels`, `Stock Movement Form`, `Line Simulator Playback`, `Durian Mascot Animation`?**
  _High betweenness centrality (0.020) - this node is a cross-community bridge._
- **Why does `Machine` connect `Chat Actions Tests` to `Message Broker & Usage Monitoring`, `Master Data Management`, `Database Base & Catalog Models`, `Simulator & Demo POs`, `LLM Call Tracking & Evals`, `Email Intake & PDF Text`, `Floor Layout API`, `Machine Energy Monitoring`, `Peak Tariff Planning`, `PLC Demo Setup & Modbus`, `Machine Replans & Notifications`, `Chat Reply Generation`, `Machine Monitoring Sources`, `Demo Scenarios Seeding`, `Material Holds & Purchasing`, `Agent Messages API`, `Core Models & Permissions Tests`, `PLC Adapter Persistence`, `Orchestrator & Real Data Tests`, `Planning Service`, `Action Proposals`, `Planning Energy Costs`, `Order Workflow Tests`, `Planning Tests`, `Dashboard KPIs & Charts`, `Attention List & Briefing`, `Huddle Orchestration`, `Settings & Scenario Checks`, `Huddle Tests`?**
  _High betweenness centrality (0.015) - this node is a cross-community bridge._
- **Are the 101 inferred relationships involving `auth_headers()` (e.g. with `test_material_and_quotation_permissions()` and `test_order_permissions_and_upload()`) actually correct?**
  _`auth_headers()` has 101 INFERRED edges - model-reasoned connections that need verification._
- **What connects `DataTableProps`, `MiniGanttProps`, `Tab` to the rest of the system?**
  _484 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Frontend API Data Types` be split into smaller, more focused modules?**
  _Cohesion score 0.0428928485043941 - nodes in this community are weakly interconnected._
- **Should `API Contract Types` be split into smaller, more focused modules?**
  _Cohesion score 0.02679011129715355 - nodes in this community are weakly interconnected._