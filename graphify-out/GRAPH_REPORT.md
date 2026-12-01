# Graph Report - Multi-AgentFactory  (2026-12-02)

## Corpus Check
- 311 files · ~306,050 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 4233 nodes · 12687 edges · 233 communities (172 shown, 38 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 516 edges (avg confidence: 0.89)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Desktop API Client & Mocks
- Desktop API Fetch & Orders Types
- Live WebSocket Connection Client
- Agent Badges & Timeline UI
- Master Data CRUD API
- Agent Map Types & Messaging
- Isometric Kit Math & Primitives
- Isometric Lathe Geometry Engine
- Energy Tariff & Shift Calendar
- Orchestrator Read Models & Schemas
- LLM Client & Cost Guardrails
- Desktop Schedule & Date Picker
- PO Extraction Models & Scenarios
- Order Document PDF Extraction
- Agent Map Scene & Geometry
- Global Assistant Window Store
- Permissions Fan-out & Replans
- Atomic Floor Layout Persistence
- Isometric Kit TypeScript Types
- Order Models & Huddle Context
- Auth Routes & Health Endpoints
- Chat Markdown & Live Refresh
- Chat Action Tool Tests
- Assistant Feed & Chat Panel
- Performance & Dashboard Audit Docs
- PLC Modbus Reader & Counters
- Orders REST API & Confirmations
- Demo Simulator CLI & Seeding
- Line Simulator Discrete Engine
- Planning Schedule & What-If API
- Order Extraction Conflict Checks
- Planning Service & Plan Options
- Delivery Confidence Calibration
- Chat Tools & Outbound Email
- Delivery Confidence & Dialog UI
- Workflow Orchestrator & Ops Tests
- Floor Editor State & Model
- Energy Waste Alerts & Tests
- Ping Mascot & Quick Chat
- Agent Huddle Shared Helpers
- SQLAlchemy Base & Catalog Models
- Material Holds & Purchasing Service
- Order Email Intake & Senders
- Plan Option Confidence Simulation
- Scheduling Constraint Solver
- Desktop Dev Dependencies
- Planning Contracts & Schemas
- Materials & Stock Movement API
- Demo Live Event Generator
- Architecture & Shared Contract Docs
- App Config & Google OAuth Crypto
- Department Permissions & Fixtures
- Quotations & Test PO Generator
- Factory Floor Page & Telemetry
- PO Revisions & Chat Threads
- Saved Simulator Lines API
- Gmail MIME & Plaintext Sync
- Idempotent Event Messaging Core
- Transactional Order Outbox Events
- PLC Adapter & Telemetry Health
- WebSocket Event Projection & Main
- Settings & Approval Policy API
- RabbitMQ & In-Memory Brokers
- Maintenance Replan & Domain Tests
- Isometric Floor Room Geometry
- Customer Counter-Offer Replies
- Playwright Electron E2E Suite
- Daily Energy Monitoring Metrics
- Attention & Audit History API
- Customer Replies & Huddles API
- Google Mail REST Endpoints
- Line Simulator Page & Panels
- Domain Pytest Shared Fixtures
- Core System & Audit Models
- Energy Plan Option Tests
- Isometric Tube & Coil Primitives
- Line Simulator Canvas Interactions
- Line Simulator State Management
- Agents Catalog & Messages API
- Machine Runtime Simulator
- Floor Scene & Station Units
- Isometric React SVG Renderer
- Approvals API & Quote Comparison
- Machine Ops & Floor Endpoint
- Chat Orchestration & Proposal Review
- Dashboard KPIs & Charts API
- Gmail Connection & OAuth Models
- Plain-English Message Describer
- Demo PO PDF Document Builders
- Figure Frame Motion & Mocks
- Isometric Geometry Projection Utils
- Machine Monitoring & Data Sources
- Broker Consumer Loop & Queues
- Action Proposals Lifecycle API
- Chat Threads REST API
- Agent Huddle Coordination Engine
- Themed Time Picker Component
- Shared Isometric Camera & Depth
- PLC Poll Persistence & Outbox
- Agent Huddle Integration Tests
- Agent Map Burst Perf Harness
- Settings Validation & FastAPI App
- Material Hold & Cancellation Tests
- Desktop Package Scripts
- PDF Viewer & Audit Diff View
- Floor Editor Spec & Docs
- Needs Attention & Morning Briefing
- Desktop Runtime Dependencies
- Stock Movement Validation Rules
- Accessible Tooltip Layer
- Line Simulator Model & Mocks
- Desktop Renderer TSConfig
- Desktop Pages & Figures Docs
- Docker Compose Stack & Deps
- Electron Main TSConfig
- Maintenance Scanning & Repair
- Retired Quality History Module
- RabbitMQ Broker Client Methods
- Line Simulator Camera Controls
- Department Permissions Admin API
- Action Proposal Pydantic Schemas
- Ownership Script Verification Tests
- Isometric Lathe Ring Helpers
- Docs Runbook
- Versions 0003 Floor Layout
- Backend Requirements
- Api Client
- Iso Kit
- React Live
- Ai Handoff
- Schemas Floor
- Backend Requirements
- Iso Gl
- Iso Gl Shared
- Docker Compose
- Scripts Ownership
- Pos 01 Standard
- Backend Requirements
- Figures Capture
- Mail Google Loopback.Test
- Desktop Tsconfig
- Electron Main
- Docs Domain Agents
- Llm Usage
- Theme Tokens
- Figures Camera Performance
- Figures Review Ui
- Shell Live Connection.Test
- E2E Run
- Schemas Envelope
- Simulator Test Scenarios
- Versions 0008 Chat Threads
- Versions 0009 Department Permissions
- Versions 0011 Gmail
- Realdata Xlsx To Csv
- Desktop Electron Builder
- Sprites Blink
- Sprites Down
- Sprites Idle
- Sprites Left
- Sprites Nod
- Sprites Right
- Sprites Up
- Iso Readme
- Figures Controls Review
- Desktop Tsconfig
- Converted 09 Word
- Plc Build
- Plc Integration Candidate
- Scripts Backup
- Core Config
- Electron Dev
- Desktop Index
- Shell Desktop Bridge
- Screenshots Agent Map
- Screenshots Factory Floor
- Desktop Tsconfig
- Plans P4
- Plans P5
- Requests P3
- Requests P4
- Requests P5
- Plc Provision
- Material   Init
- Api   Init
- Pos 08 Scanned
- Orchestrator   Init
- Plans P1
- Plans P2
- Plans P3
- Requests P2
- E2E Readme
- Converted 10 Spreadsheet 07C7A710
- Plc Package
- Scripts Check Overlap
- Scripts Check Ownership
- Scripts Restore
- External Symbol Part
- External Symbol ScheduleSlot
- External Symbol ScheduleSlot
- External Symbol post
- External Symbol ScheduleSlot
- External Symbol Part
- External Symbol CompletedProcess
- External Symbol fixture
- External Symbol skipif
- External Symbol BaseSettings
- External Symbol model_validator
- Backend Pyproject
- External Symbol QcRecordIn

## God Nodes (most connected - your core abstractions)
1. `useText()` - 173 edges
2. `User` - 128 edges
3. `apiFetch()` - 103 edges
4. `auth_headers()` - 90 edges
5. `Order` - 83 edges
6. `ScheduleSlot` - 70 edges
7. `Machine` - 67 edges
8. `ApiModel` - 57 edges
9. `useAuthStore` - 51 edges
10. `Envelope` - 42 edges

## Surprising Connections (you probably didn't know these)
- `WebSocket Reconnect Resync, Stale-Onclose Race and Queue Overflow` --conceptually_related_to--> `PyJWT, Passlib and Bcrypt Authentication Libraries`  [INFERRED]
  AI_HANDOFF.md → backend/requirements.txt
- `Orchestrator Worker Service` --references--> `aio-pika Async RabbitMQ Client`  [INFERRED]
  docker-compose.yml → backend/requirements.txt
- `process_message()` --calls--> `replace()`  [INFERRED]
  backend/app/mail/sync.py → plc/integration_candidate.py
- `power()` --calls--> `get_broker()`  [INFERRED]
  plc/verify_e2e.py → backend/app/messaging/core.py
- `power()` --calls--> `publish_event()`  [INFERRED]
  plc/verify_e2e.py → backend/app/messaging/core.py

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Consistent editable floor session** — docs_floor_editor_draft_lifecycle, docs_floor_editor_undo_redo_history, docs_floor_editor_transactional_layout_save, docs_floor_editor_machine_identity_and_placement [EXTRACTED 1.00]

## Communities (233 total, 38 thin omitted)

### Community 0 - "Desktop API Client & Mocks"
Cohesion: 0.03
Nodes (119): ApiError, registerMock(), ApprovalDecisionIn, ApprovalPack, ApprovalSummary, AssignableRole, AttentionItem, BomLineOut (+111 more)

### Community 1 - "Desktop API Fetch & Orders Types"
Cohesion: 0.04
Nodes (121): apiFetch(), retryLiveSync(), ChartOut, CustomerOut, KpiTile, OrderDetail, OrderState, OrderSummary (+113 more)

### Community 2 - "Live WebSocket Connection Client"
Cohesion: 0.04
Nodes (75): answerFromMock(), __answerFromMockForTests, API_BASE_URL, ApiFetchOptions, connectionListeners, connectSocket(), disconnectLiveEvents(), HttpMethod (+67 more)

### Community 3 - "Agent Badges & Timeline UI"
Cohesion: 0.06
Nodes (54): HuddleOut, JobRef, LocalizedMessage, MachineOverview, TimelineEntry, AGENT_LABELS, AgentBadge(), isAgentName() (+46 more)

### Community 4 - "Master Data CRUD API"
Cohesion: 0.10
Nodes (69): changed_values(), commit_or_conflict(), create_customer(), create_holiday(), create_machine(), create_part(), create_row(), create_shift() (+61 more)

### Community 5 - "Agent Map Types & Messaging"
Cohesion: 0.07
Nodes (52): AgentMessageEventData, AgentMessageOut, AgentName, AgentSummary, HealthOut, messageSentence(), MapAgent, stations (+44 more)

### Community 6 - "Isometric Kit Math & Primitives"
Cohesion: 0.06
Nodes (55): attrs(), axesAt(), axisVector(), AZIMUTH, cameraOf(), circleRing(), convexHull(), cylinder() (+47 more)

### Community 7 - "Isometric Lathe Geometry Engine"
Cohesion: 0.10
Nodes (55): add3(), angleToward(), arcPoints(), bandOf(), BANDS, chains(), circleOf(), cross3() (+47 more)

### Community 8 - "Energy Tariff & Shift Calendar"
Cohesion: 0.08
Nodes (41): tariff_for(), calendar(), cut(), in_shift(), merge(), date, datetime, time (+33 more)

### Community 9 - "Orchestrator Read Models & Schemas"
Cohesion: 0.07
Nodes (52): material_status(), Database projections shared by the approval pack and read-only chat tools., schedule_rows(), AgentMessageOut, ApiModel, AttentionItem, BomLineOut, ChartOut (+44 more)

### Community 10 - "LLM Client & Cost Guardrails"
Cohesion: 0.07
Nodes (48): Agent, AiResult, call_ai(), check_daily_limit(), _content_part(), daily_limit_usd(), DailyCostLimitReached, document_block() (+40 more)

### Community 11 - "Desktop Schedule & Date Picker"
Cohesion: 0.07
Nodes (40): MachineOut, MaintenanceWindowOut, ScheduleOut, ScheduleSlotOut, SettingsOut, DatePicker(), moveMonth(), navigate() (+32 more)

### Community 12 - "PO Extraction Models & Scenarios"
Cohesion: 0.09
Nodes (45): ExtractionModel, field_rows(), FieldValue, PurchaseLine, PurchaseOrder, BaseModel, add_scenarios(), _approvals() (+37 more)

### Community 13 - "Order Document PDF Extraction"
Cohesion: 0.09
Nodes (42): extract_document(), input_blocks(), pdf_text(), The PDF's own text layer, keeping the column layout. Empty for scans or…, Purchase order intake, field extraction, and customer drafts., Attachment, document_path(), Path (+34 more)

### Community 14 - "Agent Map Scene & Geometry"
Cohesion: 0.08
Nodes (44): createMapArt(), ducts(), segment(), spurArt(), Station, clearParcel(), Ground, MapArt (+36 more)

### Community 15 - "Global Assistant Window Store"
Cohesion: 0.08
Nodes (33): ASSISTANT_MIN_HEIGHT, ASSISTANT_MIN_WIDTH, AssistantBounds, AssistantMode, AssistantPreset, ChatPanelState, clampBounds(), clampDockWidth() (+25 more)

### Community 16 - "Permissions Fan-out & Replans"
Cohesion: 0.12
Nodes (44): Active users who have the capability. Notification fan-out passes…, users_with(), advance(), Apply the team approval timing policy to proposals from chat., advance(), apply_options(), enqueue(), finish() (+36 more)

### Community 17 - "Atomic Floor Layout Persistence"
Cohesion: 0.09
Nodes (39): get_layout(), get, put, One atomic, revision-checked write boundary for the complete floor draft., save_layout(), initial_decor(), machine_size(), Machine (+31 more)

### Community 18 - "Isometric Kit TypeScript Types"
Cohesion: 0.06
Nodes (40): Camera, ExtrudeOptions, Faded, FadeLineStyle, FigureOptions, FitOptions, LineStyle, PageOptions (+32 more)

### Community 19 - "Order Models & Huddle Context"
Cohesion: 0.09
Nodes (38): The order agent's side of a huddle: who the customer is and what the order is…, Approval, CustomerReply, Order, OrderLine, TableBase, QcPlan, QcRecord (+30 more)

### Community 20 - "Auth Routes & Health Endpoints"
Cohesion: 0.08
Nodes (38): health(), login(), me(), AsyncSession, get, post, Request, recent_failures() (+30 more)

### Community 21 - "Chat Markdown & Live Refresh"
Cohesion: 0.08
Nodes (29): LiveEvent, MachineStatus, NoticeTemplates, NotificationOut, Block, ChatMarkdown(), MACHINE_STATUSES, parseBlocks() (+21 more)

### Community 22 - "Chat Action Tool Tests"
Cohesion: 0.08
Nodes (35): tool_allowed(), auth_headers(), test_material_and_quotation_permissions(), ask(), decide(), parametrize, test_chat_can_revise_a_future_slot_and_recheck_machine(), test_count_uses_explicit_approval_once() (+27 more)

### Community 23 - "Assistant Feed & Chat Panel"
Cohesion: 0.11
Nodes (35): formatDateTime(), ActionableNotification, ChatPanel(), markVisible(), ConversationTurn(), PurchaseOrderUpdate(), ChatGlobal(), submit() (+27 more)

### Community 24 - "Performance & Dashboard Audit Docs"
Cohesion: 0.08
Nodes (42): Agent Summary Aggregate Queries, Performance Benchmarks and Repeat Checks, Shared Floor/Agent Camera Motion Geometry, Performance Verification, Fast-Anything Profiling Observations, floor-editor.md Reference, React.lazy On-Demand Page Loading, Dashboard Recharts Suite (GET /dashboard/charts/{name}) (+34 more)

### Community 25 - "PLC Modbus Reader & Counters"
Cohesion: 0.09
Nodes (30): advance_counter(), Mutate a locked slot baseline; return (changed, warning). Undercount beats…, decode(), load_mapping(), MachineMapping, ModbusReader, BaseModel, model_validator (+22 more)

### Community 26 - "Orders REST API & Confirmations"
Cohesion: 0.14
Nodes (40): cancel_order(), CancelIn, confirm_fields(), customer_answer(), CustomerAnswerIn, download_document(), field_rows(), get_customer_message() (+32 more)

### Community 27 - "Demo Simulator CLI & Seeding"
Cohesion: 0.09
Nodes (35): Holiday, main(), Simulator commands. python -m app.simulator seed [--reset] [--scenarios] create…, One event loop for both steps: the database engine is tied to the loop that…, seed_command(), build_demo_purchase_order(), email_purchase_order(), Random (+27 more)

### Community 28 - "Line Simulator Discrete Engine"
Cohesion: 0.10
Nodes (30): addWorkingTime(), BlockKind, canLink(), EventQueue, fillPeriods(), formatDuration(), formatSimTime(), hasLoop() (+22 more)

### Community 29 - "Planning Schedule & What-If API"
Cohesion: 0.10
Nodes (34): alias, WhatIfRequest, what_if(), flush_or_conflict(), get_schedule(), parse_boundary(), plan_what_if(), AsyncSession (+26 more)

### Community 30 - "Order Extraction Conflict Checks"
Cohesion: 0.11
Nodes (35): cached_extraction(), check_against_document(), check_email_conflicts(), compact(), demo_data_path(), earlier_extraction(), find_previous(), lock_document() (+27 more)

### Community 31 - "Planning Service & Plan Options"
Cohesion: 0.18
Nodes (33): overlaps(), handle(), slot_snapshot(), cached_task(), clear_proposals(), explanation_parts(), explanation_text(), late_job_needs_decision() (+25 more)

### Community 32 - "Delivery Confidence Calibration"
Cohesion: 0.13
Nodes (34): add_samples(), Calendar, count_matches(), date_at(), finished_jobs(), general_hours(), job_hours(), jobs_ahead() (+26 more)

### Community 33 - "Chat Tools & Outbound Email"
Cohesion: 0.14
Nodes (31): read_tool(), can(), load_capabilities(), AsyncSession, Like `has`, for users that did not come through `current_user` (agents,…, address(), body_for(), draft_email() (+23 more)

### Community 34 - "Delivery Confidence & Dialog UI"
Cohesion: 0.09
Nodes (23): DeliveryConfidence, ExtractedFieldOut, FieldCorrection, PlanOptionOut, confidenceLevel(), ConfidenceText(), Dialog(), Drawer() (+15 more)

### Community 35 - "Workflow Orchestrator & Ops Tests"
Cohesion: 0.22
Nodes (32): WorkflowRun, handle(), tick(), QC is a physical department outside the app (migration 0009): finishing the…, test_chat_finds_machine_by_code(), test_chat_refuses_mutation(), test_chat_unknown_machine_code_and_last_round(), test_history_and_order_replay() (+24 more)

### Community 36 - "Floor Editor State & Model"
Cohesion: 0.14
Nodes (30): FloorCatalogItem, FloorDocument, FloorLayout, GridPlacement, LayoutDecor, LayoutMachine, Action, cellSize (+22 more)

### Community 37 - "Energy Waste Alerts & Tests"
Cohesion: 0.18
Nodes (31): energy_alerts(), Attention items: machines idle but switched on, and machines drawing much more…, MachineEvent, Shift, add_machine(), idle_and_on(), power(), power_events() (+23 more)

### Community 38 - "Ping Mascot & Quick Chat"
Cohesion: 0.11
Nodes (25): Drag, DurianPrincess(), move(), resetPose(), Gaze, sendNodDuration, sprites, composerWidth (+17 more)

### Community 39 - "Agent Huddle Shared Helpers"
Cohesion: 0.16
Nodes (25): facts_text(), give_view(), order_numbers(), UUID, Shared by the agents that take part in a huddle: turn their facts into a short…, expire_periodically(), huddle_view(), main() (+17 more)

### Community 40 - "SQLAlchemy Base & Catalog Models"
Cohesion: 0.10
Nodes (24): Base, Declarative base with the columns every table shares., Abstract base: UUID primary key plus created/updated timestamps (UTC)., TableBase, BomLine, Material, Part, Parts, bills of materials, routings, materials, suppliers, quotations. (+16 more)

### Community 41 - "Material Holds & Purchasing Service"
Cohesion: 0.21
Nodes (27): active_holds(), balances(), confirm_holds(), create_purchase_requests(), expire_holds(), Forecast, huddle_facts(), latest_check() (+19 more)

### Community 42 - "Order Email Intake & Senders"
Cohesion: 0.12
Nodes (27): address_of(), EmailMetadata, known_sender(), Share document storage and received-event delivery between IMAP and upload., Customers whose email matches the sender's address, or its company domain., sender_customer_ids(), demo_data(), is_decoration() (+19 more)

### Community 43 - "Plan Option Confidence Simulation"
Cohesion: 0.20
Nodes (28): Confidence, confidence_for(), confidence_for_option(), MachineRisk, option_jobs(), Confidence for one plan option of an order, against the customer's due date., SimJob, simulate() (+20 more)

### Community 44 - "Scheduling Constraint Solver"
Cohesion: 0.13
Nodes (19): Assignment, Job, machine_time(), MachineTime, Operation, Placement, datetime, Machine (+11 more)

### Community 45 - "Desktop Dev Dependencies"
Cohesion: 0.07
Nodes (30): devDependencies, electron, electron-builder, jsdom, @playwright/test, @testing-library/dom, @testing-library/jest-dom, @testing-library/react (+22 more)

### Community 46 - "Planning Contracts & Schemas"
Cohesion: 0.13
Nodes (26): Factory capacity planning and schedule reservation., ApprovalCreated, CheckAndHoldResult, Contract, CreatePurchaseRequestsResult, CreateQcPlanResult, Empty, ExtractDocumentResult (+18 more)

### Community 47 - "Materials & Stock Movement API"
Cohesion: 0.17
Nodes (28): add_movement(), consume_holds(), cycle_count(), get_material(), list_holds(), list_materials(), lock_material(), material_rows() (+20 more)

### Community 48 - "Demo Live Event Generator"
Cohesion: 0.13
Nodes (24): dispatchLiveEvent(), emitMockEvent(), actions, active, bays, broadcastDemoMessage(), changeDemoMachine(), clock() (+16 more)

### Community 49 - "Architecture & Shared Contract Docs"
Cohesion: 0.07
Nodes (29): Auto-discovered desktop routes, Auto-discovered global panels, One approval commitment workflow, Role-based business access, Shared repository contract, Shared REST and event contracts, Temporary inventory holds, Validated idempotent messaging (+21 more)

### Community 50 - "App Config & Google OAuth Crypto"
Cohesion: 0.17
Nodes (24): AsyncClient, Application settings loaded from environment variables (.env)., authenticated(), cipher(), decrypt(), encrypt(), GoogleError, http_client() (+16 more)

### Community 51 - "Department Permissions & Fixtures"
Cohesion: 0.11
Nodes (23): DepartmentPermission, Base, A department (user role) is granted a capability. See app.core.permissions., clean_tables(), db_session(), fake_ai(), fake_broker(), FakeAi (+15 more)

### Community 52 - "Quotations & Test PO Generator"
Cohesion: 0.15
Nodes (25): Quotation, Customer, TableBase, build_test_files(), _demo(), _lathe_only_parts(), Line, date (+17 more)

### Community 53 - "Factory Floor Page & Telemetry"
Cohesion: 0.13
Nodes (20): FloorMachine, FloorOut, LiveEventDataMap, useRole(), useDemoEvents(), emptyMachines, FactoryFloor(), MachineRoster() (+12 more)

### Community 54 - "PO Revisions & Chat Threads"
Cohesion: 0.18
Nodes (23): link_previous(), Release an old order when its revision is ready. A duplicate or a revision of…, create_thread(), post, ChatEntry, ChatReadState, ChatThread, TableBase (+15 more)

### Community 55 - "Saved Simulator Lines API"
Cohesion: 0.17
Nodes (25): create_line(), delete_line(), design_json(), get_line(), list_lines(), _pick(), prepare_scenario(), AsyncSession (+17 more)

### Community 56 - "Gmail MIME & Plaintext Sync"
Cohesion: 0.18
Nodes (19): html_body(), plain_html(), PlainText, MIME is untrusted data. No HTML execution or filename-based type trust., signature_ok(), poll_once(), process_message(), Gmail ingress reuses the existing MIME, reply and document intake services. (+11 more)

### Community 57 - "Idempotent Event Messaging Core"
Cohesion: 0.15
Nodes (25): _already_processed(), ContractError, is_transient(), _json_ready(), _mark_processed(), publish_event(), publish_result(), publish_task() (+17 more)

### Community 58 - "Transactional Order Outbox Events"
Cohesion: 0.12
Nodes (22): async_sessionmaker, AsyncEngine, flush_events(), AsyncSession, UUID, Persist order events with the originating mutation and deliver after commit., stage_event(), Any (+14 more)

### Community 59 - "PLC Adapter & Telemetry Health"
Cohesion: 0.30
Nodes (22): handle(), Adapter, PlcSettings, BaseSettings, Reading, MachineTelemetryHealth, PlcJobCounter, Base (+14 more)

### Community 60 - "WebSocket Event Projection & Main"
Cohesion: 0.10
Nodes (19): main(), project_event(), `capabilities` is the viewer's current grant set; None means the department…, Durable factory workflow coordination., main(), poll(), drain_events(), Department permissions: admin parity, server enforcement, admin-only… (+11 more)

### Community 61 - "Settings & Approval Policy API"
Cohesion: 0.17
Nodes (23): approval_policy(), effective_settings(), AsyncSession, get, patch, post, Wipes every table and loads the demo data again, like `python -m app.simulator…, Env defaults, overridden by rows in app_settings. Agents should read thresholds… (+15 more)

### Community 62 - "RabbitMQ & In-Memory Brokers"
Cohesion: 0.15
Nodes (19): Delivery, InMemoryBroker, Brokers: RabbitBroker (aio-pika) for real use, InMemoryBroker for tests.…, Test broker. Records every publish; delivers to registered consumers when…, A received message, independent of the broker., AMQP topic matching: '*' is one word, '#' is zero or more words., topic_matches(), make_delivery_handler() (+11 more)

### Community 63 - "Maintenance Replan & Domain Tests"
Cohesion: 0.21
Nodes (24): MaintenanceEvent, ReplanForMachinePayload, capacity(), make_order(), fixture, test_breakdown_history_raises_the_risk(), test_plan_options_get_a_confidence(), at() (+16 more)

### Community 64 - "Isometric Floor Room Geometry"
Cohesion: 0.22
Nodes (22): floorArt(), assemble(), base(), bench(), carton(), decorArt(), loadingWing(), rackBody() (+14 more)

### Community 65 - "Customer Counter-Offer Replies"
Cohesion: 0.22
Nodes (20): mentions(), count(), handle(), Mailbox, poll(), Customer replies to counter-offers become replies, not new orders. Fake AI only., Serves the same email under two UIDs, like test_order.Mailbox., reply_email() (+12 more)

### Community 66 - "Playwright Electron E2E Suite"
Cohesion: 0.20
Nodes (20): api(), API_BASE_URL, apiToken(), ApprovalSummary, bringOrderToApproval(), launchDesktop(), logIn(), logInAsManager() (+12 more)

### Community 67 - "Daily Energy Monitoring Metrics"
Cohesion: 0.17
Nodes (22): add_span(), continuous(), daily_energy(), DayEnergy, idle_alert(), kwh(), money(), normal_running_kw() (+14 more)

### Community 68 - "Attention & Audit History API"
Cohesion: 0.16
Nodes (21): attention(), AsyncSession, get, The "needs attention" list shown on the dashboard. Read-only, no AI calls., audit_query(), csv_value(), export_csv(), history() (+13 more)

### Community 69 - "Customer Replies & Huddles API"
Cohesion: 0.13
Nodes (20): handle_reply(), list_replies(), AsyncSession, get, post, UUID, Customer replies to counter-offers, read by the Order agent…, list_huddles() (+12 more)

### Community 70 - "Google Mail REST Endpoints"
Cohesion: 0.21
Nodes (21): connection_json(), create_draft(), email_attachment(), email_detail(), emails(), google_complete(), google_disconnect(), google_start() (+13 more)

### Community 71 - "Line Simulator Page & Panels"
Cohesion: 0.13
Nodes (18): DesignProblem, MACHINE_TYPES, machineTypeInfo, SimulationResult, Confirm, Dot, PALETTE, SPEEDS (+10 more)

### Community 72 - "Domain Pytest Shared Fixtures"
Cohesion: 0.15
Nodes (19): get_settings(), Catalog, insert_order(), planning_clock(), AsyncSession, date, fixture, utc_factory() (+11 more)

### Community 73 - "Core System & Audit Models"
Cohesion: 0.18
Nodes (18): All database models. Import from here: `from app.models import Order`., CustomerMessage, ActionProposal, AgentMessage, AppSetting, AuditLog, LlmCall, Notification (+10 more)

### Community 74 - "Energy Plan Option Tests"
Cohesion: 0.23
Nodes (21): at(), energy_settings(), heavy_machine(), machine(), options(), Energy cost on plan options and the cheaper-energy option., tariff(), test_cheaper_energy_option_is_offered_and_recommended() (+13 more)

### Community 75 - "Isometric Tube & Coil Primitives"
Cohesion: 0.16
Nodes (19): coil(), depthOf(), dotGrid(), fitProjection(), iso(), pathOf(), pointsAt(), sideRing() (+11 more)

### Community 76 - "Line Simulator Canvas Interactions"
Cohesion: 0.13
Nodes (19): MachineState, Gesture, LineCanvas(), deleteItem(), onKeyDown(), onPointerUp(), targetAt(), linkPath() (+11 more)

### Community 77 - "Line Simulator State Management"
Cohesion: 0.16
Nodes (19): onPointerMove(), countUpTo(), LineSimulatorPage(), addBlock(), changeDesign(), guardUnsaved(), loadDesign(), run() (+11 more)

### Community 78 - "Agents Catalog & Messages API"
Cohesion: 0.21
Nodes (20): agent(), agent_catalog(), agent_messages(), agents(), message_page(), messages_for(), order_messages(), get (+12 more)

### Community 79 - "Machine Runtime Simulator"
Cohesion: 0.18
Nodes (15): MachineSimulation, datetime, Machine, UUID, Remembers what the simulator last told the system, so it only publishes changes., One simulation step. Returns the events it published., What the machine draws: running (maybe too much), idle (switched on), or off., Send a kW reading when the state changes, and at least every… (+7 more)

### Community 80 - "Floor Scene & Station Units"
Cohesion: 0.14
Nodes (12): activateOnKey(), kindFor(), StationUnit, floorCell(), CartArrival, cartOpacity(), FloorScene(), FloorSceneEditing (+4 more)

### Community 81 - "Isometric React SVG Renderer"
Cohesion: 0.13
Nodes (15): Flat, KeyMark, LegendKey, LineTone, SolidPaths, Tone, Dots(), IsoFigureProps (+7 more)

### Community 82 - "Approvals API & Quote Comparison"
Cohesion: 0.22
Nodes (19): ApprovalDecisionIn, as_dict(), allowed(), approval_query(), compare_quote(), decide(), get_row(), inbox() (+11 more)

### Community 83 - "Machine Ops & Floor Endpoint"
Cohesion: 0.21
Nodes (19): jobs_for(), `slot_for` plus the job's latest count for many machines in at most three…, The job a machine event belongs to: the latest job that has started. After its…, slot_for(), breakdown(), find_machine(), floor(), output() (+11 more)

### Community 84 - "Chat Orchestration & Proposal Review"
Cohesion: 0.21
Nodes (19): can_review(), describe_proposal(), Who may draft, see, or decide a proposal of this kind., chat(), chat_frame(), generate_reply(), previous_turns(), process_chat_turn() (+11 more)

### Community 85 - "Dashboard KPIs & Charts API"
Cohesion: 0.26
Nodes (19): average(), chart(), completed(), corrections(), decision_times(), group_points(), kpi_tiles(), kpis() (+11 more)

### Community 86 - "Gmail Connection & OAuth Models"
Cohesion: 0.19
Nodes (16): MailConnection, MailOAuthState, TableBase, Shared Gmail mailbox, durable OAuth state and mail delivery records., connection(), gmail(), mail_order(), fixture (+8 more)

### Community 87 - "Plain-English Message Describer"
Cohesion: 0.17
Nodes (16): alert_agent(), describe(), describe_message(), event_sentence(), plural(), One plain-English sentence per agent message, and which agent raised each…, A short sentence for one agent message. Missing payload fields only make it…, `message` is an AgentMessage row or an Envelope. Pass `payload={}` to hide… (+8 more)

### Community 88 - "Demo PO PDF Document Builders"
Cohesion: 0.23
Nodes (18): _classic_table(), _compact(), demo_extraction(), DemoPurchaseOrder, _faxed(), _letter(), make_purchase_order(), _money() (+10 more)

### Community 89 - "Figure Frame Motion & Mocks"
Cohesion: 0.15
Nodes (10): demoInProgress(), demoMessageLog(), useFigureFrames(), useMotionVisibility(), demoHuddle(), installAgentMocks(), scopes, summary() (+2 more)

### Community 90 - "Isometric Geometry Projection Utils"
Cohesion: 0.14
Nodes (20): strip(), cameraOf(), convexHull(), dotGrid(), extrude(), iso(), knurl(), oriented() (+12 more)

### Community 91 - "Machine Monitoring & Data Sources"
Cohesion: 0.18
Nodes (14): apply_reading(), close_breakdowns(), expected_end(), MachineDataSource, ManualSource, minutes_behind(), OpcUaSource, datetime (+6 more)

### Community 92 - "Broker Consumer Loop & Queues"
Cohesion: 0.16
Nodes (15): agent_queue(), get_broker(), InMemoryBroker, ValueError, Consume a queue forever. Agents: run_consumer("agent.material", handle) (bound…, Tests use this to install an InMemoryBroker., run_consumer(), set_broker() (+7 more)

### Community 93 - "Action Proposals Lifecycle API"
Cohesion: 0.23
Nodes (17): apply_proposal(), by_code(), check_kind(), decide(), draft(), get_proposal(), list_proposals(), machine_baseline() (+9 more)

### Community 94 - "Chat Threads REST API"
Cohesion: 0.22
Nodes (17): EntryOut, list_threads(), MessagePage, messages(), BaseModel, get, patch, UUID (+9 more)

### Community 95 - "Agent Huddle Coordination Engine"
Cohesion: 0.20
Nodes (17): Huddle, A short meeting of the agents about one problem that hits several orders…, ask_agents(), decide(), localize_views(), matching_translation(), maybe_start(), option_line() (+9 more)

### Community 96 - "Themed Time Picker Component"
Cohesion: 0.16
Nodes (13): isTime(), numbers, pad(), Part, TimePicker(), choosePart(), close(), commit() (+5 more)

### Community 97 - "Shared Isometric Camera & Depth"
Cohesion: 0.18
Nodes (16): mapCamera, { stationArt, railArt, roomArt, ducts }, cartTrack(), canvas, compareDepth(), GeometryDetail, Ink, roomCamera() (+8 more)

### Community 98 - "PLC Poll Persistence & Outbox"
Cohesion: 0.19
Nodes (14): alert(), PLC poll persistence, using monitoring job selection and the shared…, stage(), telemetry(), _announce(), emit(), notify_once(), AsyncSession (+6 more)

### Community 99 - "Agent Huddle Integration Tests"
Cohesion: 0.30
Nodes (16): advance(), answer_views(), breakdown_hitting(), latest_huddle(), pick_reply(), Agent huddle: agents meet when one machine problem hits several orders. Fake AI…, Run the speaking agents on their huddle_view tasks, each with a fake AI view., test_agent_view_falls_back_to_facts_when_ai_fails() (+8 more)

### Community 100 - "Agent Map Burst Perf Harness"
Cohesion: 0.13
Nodes (12): args, browserVersion, desktopDir, durationMs, percentile(), port, results, runScenario() (+4 more)

### Community 101 - "Settings Validation & FastAPI App"
Cohesion: 0.14
Nodes (10): APIRouter, BaseSettings, model_validator, Production refuses to start with the example secrets; demo mode only warns., Settings, discover_routers(), test_production_refuses_placeholder_secrets(), parametrize (+2 more)

### Community 102 - "Material Hold & Cancellation Tests"
Cohesion: 0.28
Nodes (15): handle(), check_and_hold(), make_stock(), add_bom(), H1: a closed order keeps no stock, machine time or draft purchase requests., C2: issued stock must not be counted twice (once as stock, once as a hold)., test_cancel_frees_holds_slots_and_purchase_requests(), test_issuing_material_uses_up_the_order_hold() (+7 more)

### Community 103 - "Desktop Package Scripts"
Cohesion: 0.12
Nodes (15): description, main, name, private, scripts, build, dev, dev:web (+7 more)

### Community 104 - "PDF Viewer & Audit Diff View"
Cohesion: 0.19
Nodes (13): fileUrl(), USE_MOCKS, AuditEntryOut, PdfViewer(), changedKeys(), DiffView(), HistoryFilters, HistoryPage() (+5 more)

### Community 105 - "Floor Editor Spec & Docs"
Cohesion: 0.20
Nodes (16): Admin-only layout editing, Floor and machine API compatibility, Floor layout PostgreSQL acceptance checks, Floor editor browser acceptance checks, Saved floor decor catalog, Derived initial floor layout, Floor-edit draft lifecycle, Validated floor resizing (+8 more)

### Community 106 - "Needs Attention & Morning Briefing"
Cohesion: 0.27
Nodes (13): attention_items(), briefing_text(), item(), local_day(), The "needs attention" list and the morning briefing. Built from database…, Once a day, from BRIEFING_HOUR local time, tell managers and planners what…, send_morning_briefing(), add_order() (+5 more)

### Community 107 - "Desktop Runtime Dependencies"
Cohesion: 0.13
Nodes (15): dependencies, react, react-dom, react-is, react-router-dom, recharts, @tanstack/react-query, zustand (+7 more)

### Community 108 - "Stock Movement Validation Rules"
Cohesion: 0.26
Nodes (9): MaterialOut, MovementType, MOVEMENT_LABELS, MovementDraft, signedQuantity(), toMovementRequest(), validateMovement(), EMPTY_DRAFT (+1 more)

### Community 109 - "Accessible Tooltip Layer"
Cohesion: 0.28
Nodes (13): Hint, TooltipLayer(), clearTimers(), detachDescription(), hide(), onFocusIn(), onFocusOut(), onKeyDown() (+5 more)

### Community 110 - "Line Simulator Model & Mocks"
Cohesion: 0.21
Nodes (12): LineBlock, LineDesign, find(), lines, BLOCK_HEIGHT, BLOCK_WIDTH, CANVAS_HEIGHT, CANVAS_WIDTH (+4 more)

### Community 111 - "Desktop Renderer TSConfig"
Cohesion: 0.13
Nodes (15): compilerOptions, allowJs, checkJs, esModuleInterop, isolatedModules, jsx, module, moduleResolution (+7 more)

### Community 112 - "Desktop Pages & Figures Docs"
Cohesion: 0.13
Nodes (15): Dashboards and chart table views, Desktop page workflows, Global chat notifications and refresh, Keyboard and reduced-motion support, Role-filtered navigation, Shared UI building blocks, Transient delivery cart, Live isometric factory floor (+7 more)

### Community 113 - "Docker Compose Stack & Deps"
Cohesion: 0.26
Nodes (14): SQLAlchemy Async, asyncpg and Alembic Database Stack, FastAPI Backend API Service, Scheduled Postgres and Documents Backup Service, Alembic Migrate Tool Service, Orchestrator Worker Service, PostgreSQL 16 Database Service, RabbitMQ 3 Management Broker Service, Simulator Seed Tool Service (+6 more)

### Community 114 - "Electron Main TSConfig"
Cohesion: 0.14
Nodes (13): compilerOptions, esModuleInterop, module, moduleResolution, outDir, rootDir, skipLibCheck, strict (+5 more)

### Community 115 - "Maintenance Scanning & Repair"
Cohesion: 0.27
Nodes (10): Publish a machine availability change once per maintenance record and window.…, scan(), main(), expected_end(), datetime, How long an open breakdown will probably last, from the machine's own past…, Average length of each machine's finished breakdowns of at least `min_minutes`,…, A whole number of typical repairs after the start, the first one still ahead of… (+2 more)

### Community 116 - "Retired Quality History Module"
Cohesion: 0.33
Nodes (10): create_plan(), get_plan(), get_records(), huddle_facts(), Create and verify production inspections., Per order: inspections failed on it, and failures on the same parts in the last…, verify(), get (+2 more)

### Community 117 - "RabbitMQ Broker Client Methods"
Cohesion: 0.20
Nodes (3): RabbitBroker, Consume forever. prefetch=1 gives one-at-a-time processing (used by the…, DeliveryHandler

### Community 118 - "Line Simulator Camera Controls"
Cohesion: 0.26
Nodes (9): clampZoom(), fitView(), useLineCamera(), change(), onKeyDown(), onPointerEnd(), onPointerMove(), zoom() (+1 more)

### Community 119 - "Department Permissions Admin API"
Cohesion: 0.33
Nodes (10): CapabilityOut, current_grants(), GrantsIn, PermissionsOut, BaseModel, get, put, Admin screen for department permissions. Only admins; nobody can grant admin-… (+2 more)

### Community 120 - "Action Proposal Pydantic Schemas"
Cohesion: 0.33
Nodes (10): ActionInput, BreakdownInput, MachineChange, MachineInput, ProposalOut, BaseModel, ScheduleConflict, ScheduleInput (+2 more)

### Community 121 - "Ownership Script Verification Tests"
Cohesion: 0.44
Nodes (10): commit_file(), git(), make_repo(), CompletedProcess, Path, The ownership checker catches files outside a person's paths and files changed…, run_checker(), test_check_fails_for_file_outside_owned_paths() (+2 more)

### Community 122 - "Isometric Lathe Ring Helpers"
Cohesion: 0.40
Nodes (11): arcOf(), bandOfProfile(), bandsOf(), disc(), groupsOf(), lathe(), ringBand(), rodOut() (+3 more)

### Community 123 - "Docs Runbook"
Cohesion: 0.18
Nodes (11): Durable order state machine, Factory orchestrator services, QC completion gate, Role-filtered WebSockets, Serialized approval decisions, Timezone-aware KPI calculations, Back-dated recovery records, Backup and restore procedure (+3 more)

### Community 124 - "Versions 0003 Floor Layout"
Cohesion: 0.24
Nodes (7): downgrade(), cleanup(), init(), Test-only local inputs: presence of /var/run/runtime/fault-N sets %IX0.N. This…, stop_loop(), update_inputs(), RuntimeError

### Community 125 - "Backend Requirements"
Cohesion: 0.31
Nodes (10): Pytest, HTTPX and Ruff Verification Libraries, Order Agent Worker Service, GreenMail Standalone Test Mail Server, Order Agent, Gmail Backend Environment and Fernet Token Encryption, Electron IPv4 Loopback OAuth Connection Flow, Shared Organisation Gmail Integration, Gmail Automated Mock Tests and Live OAuth Manual Test Script (+2 more)

### Community 126 - "Api Client"
Cohesion: 0.24
Nodes (5): cell(), clickCell(), errors, mouseCell(), output

### Community 127 - "Iso Kit"
Cohesion: 0.29
Nodes (10): attrs(), dotsSvg(), fadedSvg(), fadeLineSvg(), figureSvg(), groupSvg(), lineSvg(), pathOf() (+2 more)

### Community 128 - "React Live"
Cohesion: 0.31
Nodes (8): asksForStillness(), follow(), spring, Stage(), useEased(), useInView(), useLoop(), useStillness()

### Community 129 - "Ai Handoff"
Cohesion: 0.39
Nodes (9): Agent Map Message-Burst Rendering Cost, Multi-AgentFactory Assessment and Handoff Record, GET /api/floor N+1 Query and Advisory Lock Contention, Factory Floor Refresh-Trigger Amplification and Query Key Mismatch, Missing Live-Client and Floor Refetch Regression Coverage, Multi-Agent Path Ownership Model, Disconnected and Stale Data UX Gap, Untracked Literal Tilde Directory Repo Hygiene Issue (+1 more)

### Community 130 - "Schemas Floor"
Cohesion: 0.36
Nodes (8): CatalogItem, Decor, LayoutIn, LayoutMachine, LayoutOut, Placement, BaseModel, The editable layout contains no live production state.

### Community 131 - "Backend Requirements"
Cohesion: 0.25
Nodes (9): PyModbus Industrial Protocol Client, Maintenance Agent Worker Service, Monitoring Agent Worker Service, PLC Modbus Adapter Worker Service, OpenPLC Runtime Container Service, Opt-In PLC Docker Compose Overlay, Maintenance Agent, Monitoring Agent (+1 more)

### Community 132 - "Iso Gl"
Cohesion: 0.25
Nodes (4): burst(), GLSL_ISO, GLSL_TURN, smooth()

### Community 133 - "Iso Gl Shared"
Cohesion: 0.25
Nodes (4): burst(), GLSL_ISO, GLSL_TURN, smooth()

### Community 134 - "Docker Compose"
Cohesion: 0.22
Nodes (9): Material Agent Worker Service, Planning Agent Worker Service, Demo Mode Data Simulator, Line Simulator (Desktop Engine), Material Agent, Orchestrator Agent, Runtime Agent Hierarchy and Ownership Table, Planning Agent (+1 more)

### Community 135 - "Scripts Ownership"
Cohesion: 0.50
Nodes (8): changed_files(), command_check(), command_overlap(), command_owner(), entry_matches(), load_rules(), main(), owners_of()

### Community 136 - "Pos 01 Standard"
Cohesion: 0.25
Nodes (8): 01-standard purchase order, ACME PO-100, 02-landscape purchase order, 03-two-columns purchase order, 04-small-form purchase order, 05-commercial purchase order, 06-supplier-copy purchase order, 07-two-page purchase order

### Community 137 - "Backend Requirements"
Cohesion: 0.29
Nodes (7): aio-pika Async RabbitMQ Client, PyJWT, Passlib and Bcrypt Authentication Libraries, Cryptography Library (Fernet Encryption), Document and Report Processing Libraries, FastAPI and Uvicorn Web Stack, Backend Python Requirements Manifest, Google OR-Tools Optimization Library

### Community 139 - "Mail Google Loopback.Test"
Cohesion: 0.29
Nodes (5): assert, { connectGoogleMail, cancelGoogleMail }, { createServer }, { randomBytes }, { test, afterEach }

### Community 140 - "Desktop Tsconfig"
Cohesion: 0.29
Nodes (6): exclude, include, src, src/iso/**/*.mjs, tests, vite.config.ts

### Community 141 - "Electron Main"
Cohesion: 0.53
Nodes (4): readSecureStore(), registerIpc(), RENDERER_DIR, SECURE_STORE_FILE()

### Community 142 - "Docs Domain Agents"
Cohesion: 0.33
Nodes (6): CP-SAT planning, Domain agent implementation, Material movement ledger, Order intake and extraction, Read-only what-if planning, Transactional schedule locking

### Community 143 - "Llm Usage"
Cohesion: 0.50
Nodes (4): add_usage(), Decimal, Collects LLM token usage while one message is being handled, so its result can…, UsageTotals

### Community 144 - "Theme Tokens"
Cohesion: 0.60
Nodes (5): Dark theme, Shared desktop design tokens, Layout, spacing and typography tokens, Default light theme, Machine-status theme palettes

### Community 146 - "Figures Review Ui"
Cohesion: 0.50
Nodes (4): errors, inspect(), out, shot()

### Community 148 - "E2E Run"
Cohesion: 0.40
Nodes (4): desktopModules, e2eDirectory, playwrightCli, result

### Community 149 - "Schemas Envelope"
Cohesion: 0.67
Nodes (3): datetime, The envelope every RabbitMQ message uses (contract section G)., utc_now()

### Community 150 - "Simulator Test Scenarios"
Cohesion: 0.50
Nodes (4): Factory test scenarios, Fourteen staged test orders, Generated purchase order layouts, Machine outage scenarios

### Community 154 - "Realdata Xlsx To Csv"
Cohesion: 0.67
Nodes (3): col_index(), main(), Convert every sheet of an xlsx to CSV using only the standard library.

### Community 155 - "Desktop Electron Builder"
Cohesion: 0.50
Nodes (4): Build-time server address, DMG and AppImage packaging, Factory Commit installers, NSIS Windows installer

### Community 156 - "Sprites Blink"
Cohesion: 0.67
Nodes (4): Global Chat Animated Mascot UI Asset, Blinking Closed-Eyes Expression State, Durian Chat Mascot Character, Durian Mascot Blink Sprite (blink.png)

### Community 157 - "Sprites Down"
Cohesion: 0.67
Nodes (4): Downward Gaze Pose (Oversized Oval Eyes with Low Pie-Slice Pupils), Spiky Green Durian Mascot (Brown Stem, Mint Blush Cheeks, Smile, Small Feet), Desktop Global Chat Directional Mascot UI Sprite Asset, Durian Mascot Downward-Gaze Sprite (down.png)

### Community 158 - "Sprites Idle"
Cohesion: 0.50
Nodes (4): Desktop Global Chat Mascot Default UI Asset, Spiky Green Durian Character (Brown Stem, Pie-Cut Oval Eyes, Mint Blush Cheeks, Smile, Stubby Feet), Durian Mascot Idle Sprite (idle.png), Idle Sprite State (Upright, Neutral Resting Smile, Attentive Open Eyes)

### Community 159 - "Sprites Left"
Cohesion: 0.67
Nodes (4): Global Chat Mascot UI Sprite Asset, Spiky Green Durian Mascot Character, Leftward Eye-Gaze Pose State, Left-Looking Durian Mascot Sprite (left.png)

### Community 160 - "Sprites Nod"
Cohesion: 0.83
Nodes (4): Global Chat Acknowledgment Sprite State, Spiky Green Durian Mascot, Smiling Downward-Gazing Nod Pose, Nod Sprite Asset (nod.png)

### Community 161 - "Sprites Right"
Cohesion: 0.67
Nodes (4): Global Chat Directional Mascot UI Sprite Asset, Spiky Green Durian Mascot Character (cartoon green spiky fruit body, brown top-left stem, bold dark-green outline, smiling mouth, pale mint blush cheeks, two small feet), Rightward Gaze Pose (large vertical oval eyes with dark pie-cut pupils shifted right, friendly smile), Global Chat Mascot Right-Looking Sprite (right.png)

### Community 162 - "Sprites Up"
Cohesion: 0.50
Nodes (4): Global Chat Mascot UI Asset, Durian Mascot Sprite (Up Gaze), Upward Gaze Sprite Pose, Spiky Green Durian Cartoon Character Design

### Community 163 - "Iso Readme"
Cohesion: 0.50
Nodes (4): Isometric projection renderer, React drawing components, Vendored Anatomy kit, Visibility-aware live hooks

### Community 165 - "Desktop Tsconfig"
Cohesion: 0.50
Nodes (4): lib, DOM, DOM.Iterable, ES2022

### Community 166 - "Converted 09 Word"
Cohesion: 0.50
Nodes (4): ACME customer, Purchase order PO-100, Converted Word purchase order fixture, PX-14 order line

### Community 167 - "Plc Build"
Cohesion: 0.50
Nodes (3): dir, result, source

### Community 168 - "Plc Integration Candidate"
Cohesion: 0.67
Nodes (3): candidate(), Candidate shared-owner changes, applied ONLY inside a disposable validation…, replace()

### Community 169 - "Scripts Backup"
Cohesion: 0.83
Nodes (3): fail(), backup.sh script, take_backup()

### Community 180 - "Desktop Index"
Cohesion: 0.67
Nodes (3): Content Security Policy, Desktop HTML entry point, React root mount

### Community 182 - "Screenshots Agent Map"
Cohesion: 0.67
Nodes (3): Agent map reference screenshot, Isometric agent control room, Quiet figure framing

### Community 183 - "Screenshots Factory Floor"
Cohesion: 0.67
Nodes (3): Factory floor reference screenshot, Isometric production hall, Quiet machine interaction framing

### Community 184 - "Desktop Tsconfig"
Cohesion: 0.67
Nodes (3): types, vite/client, vitest/globals

### Community 185 - "Plans P4"
Cohesion: 0.67
Nodes (3): Auto-discovered typed pages, Dashboard contract names, Desktop workflow implementation plan

### Community 186 - "Plans P5"
Cohesion: 0.67
Nodes (3): Figure verification matrix, Isometric figure implementation plan, Reusable machine and station geometry

### Community 187 - "Requests P3"
Cohesion: 0.67
Nodes (3): Explicit live notification recipients, Orchestrator integration requests, Transactional outbox request

### Community 188 - "Requests P4"
Cohesion: 0.67
Nodes (3): Desktop integration assumptions, Plain-text chat tool protocol, Shared dashboard chart names

### Community 189 - "Requests P5"
Cohesion: 0.67
Nodes (3): Authoritative agent activity gap, Explicit material issue destination, Isometric figure integration requests

## Knowledge Gaps
- **409 isolated node(s):** `Pair`, `Camera`, `ExtrudeOptions`, `Faded`, `FadeLineStyle` (+404 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1134 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **38 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `User` connect `Master Data CRUD API` to `PO Extraction Models & Scenarios`, `Order Document PDF Extraction`, `Permissions Fan-out & Replans`, `Atomic Floor Layout Persistence`, `Auth Routes & Health Endpoints`, `Chat Action Tool Tests`, `Orders REST API & Confirmations`, `Demo Simulator CLI & Seeding`, `Planning Schedule & What-If API`, `Chat Tools & Outbound Email`, `Order Email Intake & Senders`, `Materials & Stock Movement API`, `Department Permissions & Fixtures`, `Quotations & Test PO Generator`, `PO Revisions & Chat Threads`, `Saved Simulator Lines API`, `Transactional Order Outbox Events`, `Settings & Approval Policy API`, `Attention & Audit History API`, `Customer Replies & Huddles API`, `Core System & Audit Models`, `Agents Catalog & Messages API`, `Approvals API & Quote Comparison`, `Chat Orchestration & Proposal Review`, `Gmail Connection & OAuth Models`, `Action Proposals Lifecycle API`, `Chat Threads REST API`, `Department Permissions Admin API`?**
  _High betweenness centrality (0.030) - this node is a cross-community bridge._
- **Why does `useText()` connect `Desktop API Fetch & Orders Types` to `Themed Time Picker Component`, `Live WebSocket Connection Client`, `Agent Badges & Timeline UI`, `Delivery Confidence & Dialog UI`, `Agent Map Types & Messaging`, `Ping Mascot & Quick Chat`, `Floor Editor State & Model`, `PDF Viewer & Audit Diff View`, `Line Simulator Page & Panels`, `Desktop Schedule & Date Picker`, `Line Simulator Canvas Interactions`, `Line Simulator State Management`, `Stock Movement Validation Rules`, `Global Assistant Window Store`, `Floor Scene & Station Units`, `Chat Markdown & Live Refresh`, `Factory Floor Page & Telemetry`, `Assistant Feed & Chat Panel`?**
  _High betweenness centrality (0.022) - this node is a cross-community bridge._
- **Why does `Machine` connect `Atomic Floor Layout Persistence` to `Master Data CRUD API`, `Energy Tariff & Shift Calendar`, `PO Extraction Models & Scenarios`, `Order Document PDF Extraction`, `Permissions Fan-out & Replans`, `Order Models & Huddle Context`, `Chat Action Tool Tests`, `Demo Simulator CLI & Seeding`, `Planning Service & Plan Options`, `Workflow Orchestrator & Ops Tests`, `Energy Waste Alerts & Tests`, `Scheduling Constraint Solver`, `PLC Adapter & Telemetry Health`, `WebSocket Event Projection & Main`, `Maintenance Replan & Domain Tests`, `Daily Energy Monitoring Metrics`, `Domain Pytest Shared Fixtures`, `Core System & Audit Models`, `Energy Plan Option Tests`, `Machine Ops & Floor Endpoint`, `Chat Orchestration & Proposal Review`, `Dashboard KPIs & Charts API`, `Plain-English Message Describer`, `Machine Monitoring & Data Sources`, `Action Proposals Lifecycle API`, `Agent Huddle Coordination Engine`, `PLC Poll Persistence & Outbox`, `Agent Huddle Integration Tests`, `Material Hold & Cancellation Tests`, `Needs Attention & Morning Briefing`?**
  _High betweenness centrality (0.013) - this node is a cross-community bridge._
- **Are the 78 inferred relationships involving `auth_headers()` (e.g. with `test_material_and_quotation_permissions()` and `test_order_permissions_and_upload()`) actually correct?**
  _`auth_headers()` has 78 INFERRED edges - model-reasoned connections that need verification._
- **What connects `Pair`, `Camera`, `ExtrudeOptions` to the rest of the system?**
  _409 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Desktop API Client & Mocks` be split into smaller, more focused modules?**
  _Cohesion score 0.02665308547661489 - nodes in this community are weakly interconnected._
- **Should `Desktop API Fetch & Orders Types` be split into smaller, more focused modules?**
  _Cohesion score 0.04371445547916136 - nodes in this community are weakly interconnected._