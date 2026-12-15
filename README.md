# Factory Commit

Factory Commit is a desktop application for small and medium contract manufacturers. It brings customer purchase orders, material availability, production scheduling, and shop-floor activity into one workspace so the team can see what is needed before committing to an order.

The AI assistant, **Ping**, helps users read POs, investigate order status, check factory data, and prepare proposed changes. Business services handle reservations, scheduling, and workflow transitions; consequential assistant actions require an authorized person's review.

## What the application does

- **Purchase orders:** receive POs by upload or email, extract their fields, and flag missing or conflicting information for review.
- **Order progress:** follow each order through PO review, Materials, Schedule, Simulation, and Production, with stage details, blockers, and available actions. Simulation is optional.
- **Materials and planning:** track stock movements, reservations, physical cycle counts, shortages, machine capacity, and production schedules.
- **Factory visualization:** monitor machines on an isometric floor, edit the layout visually as Admin, and inspect agent responsibilities and activity on the Agent Map.
- **Assistant and simulation:** ask Ping about live records, review its proposals, and open scenarios in the Line Simulator without changing the live production schedule.
- **Department access:** configure department capabilities in Settings. Admin has access to every department's application actions.

The desktop uses **Electron, React, TypeScript, and Vite**. The backend uses **Python 3.12, FastAPI, PostgreSQL 16, RabbitMQ, SQLAlchemy, Alembic, and OR-Tools**. AI requests use a configurable OpenAI-compatible endpoint; the example configuration uses Grafilab.

For the shared Gmail workflow, see [PO review and production release](docs/po-release.md).

## Run locally

These steps set up a **new local demo installation**. Commands run from the repository root unless stated otherwise. The examples use PowerShell; on macOS/Linux, use `cp .env.example .env` instead of `Copy-Item`.

For an existing installation with data, follow the [operations guide](docs/RUNBOOK.md) before applying migrations. Seeding is for an empty database, not an upgrade procedure.

### Prerequisites

- [Git](https://git-scm.com/) to clone the repository.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) with Linux containers and Docker Compose v2, or Docker Engine with Compose on Linux.
- [Node.js](https://nodejs.org/) **22.12 or later**, with npm, for the desktop application.
- An AI provider API key for real PO extraction and Ping. Demo PO fixtures can use the included no-AI extraction path.

Python is included in the backend container. Install Python 3.12 separately only if you want to run backend tools or the OpenPLC build tools directly on your computer.

### 1. Clone and configure

```powershell
git clone https://github.com/CHOW0516/Multi-AgentFactory.git
cd Multi-AgentFactory
Copy-Item .env.example .env
```

If `.env` already exists, edit it rather than replacing it. Open it in your editor and replace every `change-me` placeholder.

| Setting | What to configure |
| --- | --- |
| `APP_MODE` | Keep `demo` for this local setup. |
| `JWT_SECRET` | Use a strong random value of at least 32 characters. |
| `ADMIN_EMAIL`, `ADMIN_INITIAL_PASSWORD` | Set the initial Admin login. The demo accounts also use this password. |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | Use the same database password in both. Keep the Docker database hostname as `postgres`. |
| `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS`, `RABBITMQ_URL` | Keep the broker credentials and connection URL consistent. The Docker broker hostname is `rabbitmq`. |
| `IMAP_PASSWORD` | Set the local test mailbox password; Docker configures GreenMail to match it. |
| `AI_API_KEY` | Add your provider's key for real AI calls. |
| `AI_BASE_URL`, `AI_MODEL`, `AI_MODEL_*` | Keep the example provider/models or configure your own. Models must have matching entries in `AI_PRICES` and `AI_MODEL_LIMITS`. |

URL-encode special characters in passwords embedded in connection URLs. Keep `.env` and API keys out of Git. Other settings and their defaults are documented in [.env.example](.env.example).

### 2. Start the backend and workflow workers

```powershell
docker compose build api
docker compose up -d postgres rabbitmq greenmail
docker compose --profile tools run --rm migrate
docker compose --profile tools run --rm seed
docker compose up -d api orchestrator agent-order agent-material agent-planning agent-monitoring agent-maintenance
```

All backend services share the image built by `docker compose build api`. The explicit migration step prepares the database before the seed runs; the API also checks migrations when it starts.

Keep the orchestrator and agent services running. Starting only the API lets you open the app, but does not run the complete order-processing workflow.

Check the services:

```powershell
docker compose ps
```

- API health: [http://localhost:8000/api/health](http://localhost:8000/api/health)
- API documentation: [http://localhost:8000/docs](http://localhost:8000/docs)
- RabbitMQ management: [http://localhost:15672](http://localhost:15672), using your configured broker credentials.

### 3. Start the desktop application

Create `desktop/.env` with:

```dotenv
VITE_API_BASE_URL=http://localhost:8000
VITE_WS_URL=ws://localhost:8000/ws
VITE_USE_MOCKS=false
```

Then run:

```powershell
cd desktop
npm ci
npm run dev
```

This opens the Electron application. For browser development, run `npm run dev:web` instead and open [http://localhost:5173](http://localhost:5173).

If PowerShell blocks `npm.ps1`, use `npm.cmd` for the npm commands. Keep `VITE_USE_MOCKS=false` when using the real backend; `true` selects frontend mock data instead.

### 4. Sign in

The seed creates the following local demo accounts. All use the password you set in `ADMIN_INITIAL_PASSWORD`.

| Account | Email |
| --- | --- |
| Admin | Your `ADMIN_EMAIL` value; default `admin@factory.local` |
| Manager | `manager@factory.local` |
| Backup manager | `manager2@factory.local` |
| Sales | `sales@factory.local` |
| Planner | `planner@factory.local` |
| Store | `store@factory.local` |

Start with Admin to explore Settings, department permissions, and the floor editor. These are demo accounts; do not use a shared demo password for a real deployment.

## Try an order

From the repository root, send a sample PO to the local test mailbox:

```powershell
docker compose run --rm simulator python -m app.simulator send-po
```

The Order agent reads the message from GreenMail. Open **Orders**, inspect the PO and extracted fields, and use the progress section to see any review or planning action required. Some demo POs deliberately contain mistakes or ambiguous fields.

To generate POs and simulated machine activity continuously:

```powershell
docker compose up -d simulator
```

This is a demo-data source, separate from the **Line Simulator**, which lets users model production scenarios without operating real machines.

## Optional integrations

- **Shared Gmail mailbox:** Admin can connect one organisation mailbox for client email intake and reviewed outgoing messages. Local IMAP is the default; follow the [Google mailbox setup guide](docs/google-mail.md) for OAuth and encryption settings.
- **OpenPLC machine simulation:** connect an OpenPLC runtime through the read-only Modbus TCP adapter. OpenPLC is installed separately and is not required for the basic demo. Follow the [eight-machine OpenPLC setup guide](plc/demo-floor/README.md).
- **AI conversation memory:** Ping uses token-budgeted history, automatic summaries, bounded tool execution, and usage accounting. See the [AI harness guide](docs/ai-harness.md) for configuration and limitations.

## Useful commands

Run Docker commands from the repository root:

```powershell
docker compose ps
docker compose logs -f --tail 100 orchestrator agent-order
docker compose stop
```

`docker compose stop` keeps the database and document volumes. Do not use `docker compose down -v` unless you intend to delete those volumes.

From `desktop/`:

```powershell
npm test
npm run build
npm run dist
```

`npm run dist` creates an installer under `desktop/release/`. Set the desktop API/WebSocket addresses before building for another server; build Windows installers on Windows and macOS installers on macOS. Real-stack test setup is in [e2e/README.md](e2e/README.md).

## Project structure

| Directory | Contents |
| --- | --- |
| `backend/` | API, agents, workflow orchestration, database migrations, and backend tests |
| `desktop/` | Electron/React application, shared UI, isometric scenes, and frontend tests |
| `plc/` | OpenPLC programs, Modbus mappings, and integration tools |
| `e2e/` | Real-stack Electron/Playwright tests |
| `docs/` | Architecture, integration, setup, and operations guides |
| `scripts/` | Backup, restore, and repository ownership tools |
| `graphify-out/` | Generated codebase graph and reports for repository navigation |

## Further reading

- [Free cloud deployment and Windows releases](docs/cloud-deployment.md)
- [Operations, backups, and recovery](docs/RUNBOOK.md)
- [Runtime agent hierarchy](docs/agent-hierarchy.md)
- [Visual floor editor](docs/floor-editor.md)
- [Shared Gmail setup](docs/google-mail.md)
- [OpenPLC setup](plc/demo-floor/README.md)
- [AI harness and context management](docs/ai-harness.md)
- [Repository interfaces and ownership contract](docs/CONTRACT.md)
