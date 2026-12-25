<div align="center">

# Factory Commit

**Multi-Agent Operations & Scheduling Platform for Contract Manufacturing**

Unify customer purchase orders, shared Gmail intake, material reservations, OR-Tools production scheduling, OpenPLC shop-floor telemetry, and an AI operations copilot (**Ping**) in one workspace, as a Windows app or in the browser.

**[Open the app in your browser](https://multi-agentfactory.onrender.com/app)** · **[Watch the demo video](https://youtu.be/NOIa3mbG3_g)** · **[Download for Windows](https://github.com/CHOW0516/Multi-AgentFactory/releases/latest)**

[![Latest Release](https://img.shields.io/github/v/release/CHOW0516/Multi-AgentFactory?label=Download%20Windows%20Installer&style=for-the-badge&color=2563eb)](https://github.com/CHOW0516/Multi-AgentFactory/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=for-the-badge&logo=windows)](https://github.com/CHOW0516/Multi-AgentFactory/releases/latest)

![Electron](https://img.shields.io/badge/Electron-React%20%2B%20TypeScript-47848F?logo=electron&logoColor=white)
![FastAPI](https://img.shields.io/badge/Backend-Python%203.12%20%2B%20FastAPI-009688?logo=fastapi&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL%2016-336791?logo=postgresql&logoColor=white)
![RabbitMQ](https://img.shields.io/badge/Broker-RabbitMQ-FF6600?logo=rabbitmq&logoColor=white)
![OR-Tools](https://img.shields.io/badge/Scheduling-Google%20OR--Tools-4285F4?logo=google&logoColor=white)
![OpenPLC](https://img.shields.io/badge/Shop%20Floor-OpenPLC%20Modbus%20TCP-1e293b)

</div>

---

## Overview

**Factory Commit** helps small and medium contract manufacturers verify material availability, machine capacity, and delivery dates *before* committing to a customer order.

Behind the scenes, an event-driven **Orchestrator** coordinates five specialized domain agents (**Order**, **Material**, **Planning**, **Monitoring**, and **Maintenance**). Users interact with live operations through the desktop app and **Ping**, the built-in AI assistant that investigates order blockers, answers floor questions, and drafts proposals—while keeping every consequential change behind explicit human approval.

Factory Commit is a prototype. The online demo uses sample orders and simulated machine data.

---

## Key Capabilities

| Area | What It Does |
| :--- | :--- |
| **Ping AI Assistant** | Investigates order status, checks live machine/PLC data, drafts customer replies, and proposes schedule or material actions with human-in-the-loop review. |
| **Factory Mail & PO Intake** | Connects to a shared **Gmail** mailbox via OAuth, filters out non-PO emails, extracts PO line items & attachments with AI, and manages reviewed outbound replies. |
| **Customer Replies** | Drafts the reply to the customer and can attach an order confirmation PDF. A person approves it before it is sent. |
| **Materials & Reservations** | Tracks stock movements, lot reservations, cycle counts, and shortages. When material is short, it drafts the purchase request and shows the numbers behind it. |
| **OR-Tools CP-SAT Scheduling** | Builds conflict-free machine schedules with delivery-confidence replays, adaptive PLC speed profiles, peak-energy awareness, and multi-agent huddles for disruptions. "What if?" checks show the effect of a change before a plan is approved. |
| **3D Factory Floor & OpenPLC** | Visualizes machine status, part counts, power draw (`kW`), and structured fault codes via read-only **Modbus TCP (`FC03`)**, plus a visual floor layout editor for Admins. |
| **Line Simulator** | Tests what-if production and breakdown scenarios without touching the live factory schedule. |
| **Role-Based Access** | Configurable department permissions for **Admin**, **Manager**, **Sales**, **Planner**, and **Store** teams. |
| **Languages & Tutorials** | Runs in **English**, **Mandarin Chinese**, and **Bahasa Melayu**, with tutorial videos and step-by-step guides inside the app. |

---

## Try the Demo

**Judges:** the logins are in the private file submitted with our Devpost entry. The accounts listed further down are for running your own copy.

### In the Browser

Open **[multi-agentfactory.onrender.com/app](https://multi-agentfactory.onrender.com/app)**. There is nothing to install. The first load can take a minute or two while the server wakes up.

### On Windows

Ready-to-run Windows installers are published directly in **GitHub Releases** and come pre-configured to connect to the hosted cloud backend—no Docker or local setup required.

1. Go to the **[Latest Release](https://github.com/CHOW0516/Multi-AgentFactory/releases/latest)** page.
2. Download the Windows installer (`Factory Commit-*-win-x64.exe`).
3. Run the installer and launch **Factory Commit**.

> **Windows SmartScreen notice:** Because the release installer is currently unsigned, Windows may display *"Windows protected your PC"* on first launch. Click **More info → Run anyway** to continue installation.

### Built-In Accounts for Your Own Copy

When you run your own copy with fresh demo data, sign in with one of the built-in department accounts (using the password configured in `ADMIN_INITIAL_PASSWORD`):

| Role | Email | Focus Area |
| :--- | :--- | :--- |
| **Admin** | `admin@factory.local` | Full system access, Settings, Gmail/PLC setup, Floor Editor |
| **Manager** | `manager@factory.local` | Approvals, order commitment, disruption huddles |
| **Sales** | `sales@factory.local` | Purchase orders, customer replies, Factory Mail |
| **Planner** | `planner@factory.local` | Production schedules, Line Simulator, capacity |
| **Store** | `store@factory.local` | Inventory, stock movements, material reservations |

---

## Try It With Test Files

The [test-files](test-files/README.md) folder has 72 purchase order files and 59 part drawings, all made up. They cover clean POs and difficult ones: scans, missing values, repeated POs and rush dates. The guide has a 5-step quick start and says what should happen with each file.

---

## Run Locally

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/), Node.js 22 and an API key for the AI provider (Grafilab by default; any OpenAI-compatible provider works).

1. Get the code and create the settings file:

   ```bash
   git clone https://github.com/CHOW0516/Multi-AgentFactory.git
   cd Multi-AgentFactory
   cp .env.example .env
   ```

2. Open `.env`, replace every `change-me` value and set `AI_API_KEY`. Use the same database password in `POSTGRES_PASSWORD` and `DATABASE_URL`, and the same RabbitMQ password in `RABBITMQ_DEFAULT_PASS` and `RABBITMQ_URL`.

3. Start the backend with demo data:

   ```bash
   docker compose up -d postgres rabbitmq greenmail
   docker compose run --rm migrate
   docker compose run --rm seed
   docker compose up -d
   curl http://localhost:8000/api/health
   ```

   The last command should show `"status":"ok"`.

4. Start the desktop app:

   ```bash
   cd desktop
   npm ci
   npm run dev
   ```

5. Sign in as `admin@factory.local` with the `ADMIN_INITIAL_PASSWORD` from your `.env`.

The demo uses sample orders and simulated machine data. Seed only an empty database. For daily use, backups and recovery, see the [Runbook](docs/RUNBOOK.md).

---

## System Architecture

```mermaid
flowchart LR
    subgraph Client["Windows App or Browser"]
        UI["Factory Commit App<br/>Electron · React · TypeScript"]
    end

    subgraph Cloud["Cloud Backend (Render)"]
        API["FastAPI + WebSockets (/ws)"]
        ORCH["Orchestrator + Ping AI"]
        AGENTS["5 Embedded Agents<br/>Order · Material · Planning<br/>Monitoring · Maintenance"]
        API <--> ORCH
        ORCH <--> AGENTS
    end

    subgraph Infra["Managed Services & Integrations"]
        DB[("PostgreSQL 16<br/>Supabase")]
        MQ[("RabbitMQ<br/>CloudAMQP")]
        LLM["Gemini + GLM<br/>via Grafilab"]
        GMAIL["Shared Gmail<br/>OAuth 2.0"]
        PLC["OpenPLC Runtime<br/>Modbus TCP (Read-Only)"]
    end

    UI <-->|"HTTPS + WSS"| API
    Cloud <--> DB
    Cloud <--> MQ
    ORCH --> LLM
    AGENTS <--> GMAIL
    PLC -->|"FC03 Telemetry"| Cloud
```

---

## Cloud Deployment

Factory Commit is deployment-ready out of the box using [render.yaml](render.yaml) and [deploy/render/Dockerfile](deploy/render/Dockerfile).

| Component | Provider | Role |
| :--- | :--- | :--- |
| **Backend & Agents** | [Render](https://render.com) | Hosts FastAPI, WebSockets, the browser app (`/app`), and all embedded agents (`EMBED_WORKERS=true`) |
| **PostgreSQL 16** | [Supabase](https://supabase.com) | Shared relational database (use Session Pooler + `?ssl=require`) |
| **RabbitMQ** | [CloudAMQP](https://www.cloudamqp.com) | Managed AMQPS broker for agent orchestration |
| **Desktop Distribution** | GitHub Actions & Releases | Builds and publishes unsigned Windows `.exe` installers |

### Deploy Your Own Instance

1. **Provision Database & Broker:** Create a PostgreSQL database on **Supabase** (Session Pooler URI with `postgresql+asyncpg://...?ssl=require`) and a RabbitMQ instance on **CloudAMQP** (`amqps://...`).
2. **Deploy Backend on Render:** Click **New + → Blueprint** in Render, connect this repository, and provide `DATABASE_URL`, `RABBITMQ_URL`, `ADMIN_INITIAL_PASSWORD`, and `AI_API_KEY`.
   > **Tip:** Deploy Render, Supabase, and CloudAMQP in the **same region** (e.g. Singapore) for low-latency Ping responses.
3. **Publish Your Desktop Installer:**
   - Set repository variable `CLOUD_API_URL` (e.g. `https://<your-service>.onrender.com`) in **Settings → Secrets and variables → Actions → Variables**.
   - Run the **[Build and Publish Windows Installer](.github/workflows/desktop-release.yml)** workflow from the **Actions** tab (or push a `v*` tag).

For the full step-by-step cloud setup, see **[Cloud Deployment & Windows Releases](docs/cloud-deployment.md)**.

---

## Optional Integrations

- **Shared Gmail Mailbox (Factory Mail):** Connect an organization Gmail account in **Settings → Mailbox** for automated PO intake and approved replies. See [Shared Gmail Setup](docs/google-mail.md).
- **OpenPLC Shop-Floor Telemetry:** Connect real or simulated PLCs over read-only Modbus TCP (`FC03`) for live stroke counts, power telemetry (`kW`), and structured fault alerts surfaced on the isometric floor and in Ping. See [OpenPLC Setup Guide](plc/demo-floor/README.md).

---

## Tech Stack

- **Desktop:** Electron, React 18, TypeScript, Vite, TanStack Query, Zustand, Recharts, Three.js
- **Backend:** Python 3.12, FastAPI, SQLAlchemy (asyncpg), Alembic, RabbitMQ (`aio-pika`), Google OR-Tools (CP-SAT)
- **AI Layer:** Gemini and GLM models through Grafilab by default (any OpenAI-compatible provider can be configured), with token-budgeted memory, automatic summarization, and daily cost caps
- **Industrial:** OpenPLC Runtime v4, Modbus TCP (`pymodbus`)

---

## Repository Structure

| Directory | Description |
| :--- | :--- |
| `backend/` | FastAPI server, Orchestrator, 5 domain agents, Alembic migrations, and pytest suite |
| `desktop/` | Electron & React desktop application, 3D factory floor, and Vitest suite |
| `deploy/` | Production container entrypoint and cloud deployment configs |
| `plc/` | OpenPLC Ladder/ST programs, Modbus register maps, and telemetry tools |
| `e2e/` | End-to-end Electron + Playwright test suite |
| `test-files/` | Made-up purchase orders and part drawings for trying the app |
| `docs/` | Architecture, deployment, Gmail, AI harness, and operations documentation |

---

## Documentation

- [Cloud Deployment & Windows Releases](docs/cloud-deployment.md)
- [Shared Gmail Setup](docs/google-mail.md)
- [PO Review & Production Release](docs/po-release.md)
- [OpenPLC Integration Guide](plc/demo-floor/README.md)
- [Runtime Agent Hierarchy](docs/agent-hierarchy.md)
- [AI Harness & Context Management](docs/ai-harness.md)
- [Visual Floor Editor](docs/floor-editor.md)
- [Operations, Backups & Recovery](docs/RUNBOOK.md)

---

## License

Factory Commit is released under the [MIT License](LICENSE). The isometric drawing kit in `desktop/src/iso/` is third-party code under its own [MIT License](desktop/src/iso/LICENSE).
