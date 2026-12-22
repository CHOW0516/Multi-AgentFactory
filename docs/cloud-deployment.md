# Free Cloud Deployment & Windows Installer Guide

This setup hosts **Factory Commit** online. Check each provider's current quotas, backup retention and billing limits before relying on it for customer data.

The supplied Blueprint runs a **demo**. Set `APP_MODE=production` and `SEED_DEMO_ON_START=false` with a separate production database before accepting real orders. An empty `IMAP_HOST` disables IMAP. For Gmail, configure `MAIL_SOURCE=gmail` and the shared mailbox as described in [RUNBOOK.md](RUNBOOK.md). Passing readiness checks does not prove inbox delivery.

默认蓝图用于演示。接收真实订单前，应使用独立的生产数据库，并设置 `APP_MODE=production` 和 `SEED_DEMO_ON_START=false`。空的 `IMAP_HOST` 会停用 IMAP。使用 Gmail 时需配置邮件来源和共享邮箱。就绪检查通过无法证明收件正常。

| Component | Free Service | Purpose |
| :--- | :--- | :--- |
| **Shared PostgreSQL** | [Supabase](https://supabase.com) *(or [Neon](https://neon.tech))* | Shared database for all installed desktop apps |
| **RabbitMQ** | [CloudAMQP](https://www.cloudamqp.com) (*Little Lemur*) | Message broker between FastAPI and all 6 agents |
| **Backend Server** | [Render.com](https://render.com) (Free Web Service) | Runs FastAPI + Orchestrator + 5 agents in one lightweight Python process (`EMBED_WORKERS=true`) with free HTTPS + WebSockets |
| **Windows Installer** | GitHub Releases | Free `.exe` download link for users |

---

## Step 1 — Create the Free Shared Database (Supabase)

1. Sign in at **[supabase.com](https://supabase.com)** and click **New project** (choose a region near you, e.g. Singapore, and save your database password).
2. Open your project → click **Connect** (top bar) → select **Session pooler** (port `5432`, IPv4-compatible).
3. Copy the URI and make **two small edits** for Python `asyncpg`:
   - Change `postgresql://` → `postgresql+asyncpg://`
   - Add `?ssl=require` at the end
   - Example:
     ```text
     postgresql+asyncpg://postgres.xxxxxx:YOUR_PASSWORD@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?ssl=require
     ```
   *(Avoid special characters like `@` or `#` in the password, or URL-encode them.)*

> **Tip:** Supabase pauses free projects after 7 days of zero activity (click "Resume" in its dashboard). **[neon.tech](https://neon.tech)** is a drop-in free alternative that auto-wakes automatically—just change `postgresql://` to `postgresql+asyncpg://` and `sslmode=require` to `ssl=require`.

---

## Step 2 — Create Free RabbitMQ (CloudAMQP)

1. Sign in at **[cloudamqp.com](https://www.cloudamqp.com)** and click **Create New Instance**.
2. Choose the **Little Lemur (Free)** plan and a nearby region (e.g. AWS Singapore).
3. Open the instance details and copy the **AMQP URL** (`amqps://...`).

---

## Step 3 — Deploy the Backend on Render.com (Free, No Credit Card)

1. Push your latest code (including `render.yaml`) to GitHub.
2. Sign in at **[render.com](https://render.com)** with GitHub → click **New + → Blueprint**.
3. Select your `Multi-AgentFactory` repository. Render reads `render.yaml` automatically (`plan: free`, `EMBED_WORKERS=true`, auto-generated `JWT_SECRET`).
4. Fill in the prompted environment variables:
   - `DATABASE_URL` → your `postgresql+asyncpg://...?ssl=require` URL from Step 1
   - `RABBITMQ_URL` → your `amqps://...` URL from Step 2
   - `ADMIN_INITIAL_PASSWORD` → choose a strong password for initial login
   - `AI_API_KEY` → *(optional)* leave blank for no-AI demo mode, or paste your LLM API key
5. Click **Apply** and wait ~3–5 minutes for the Docker build & first migration/seed.
6. Test your live backend URL in a browser:
   ```text
   https://<your-service-name>.onrender.com/api/ready
   ```
   When it returns OK, your backend + shared database + all 6 agents are live!

> **Free-tier sleep note:** Render spins down free services after 15 minutes of inactivity and auto-wakes them in ~30–50s on the next request. During a live demo, you can optionally add a free 10-minute HTTP ping to `/api/health` on [cron-job.org](https://cron-job.org) to keep it warm.

---

## Step 4 — Build & Share the Windows Installer (`.exe`)

1. In your GitHub repo, go to **Settings → Secrets and variables → Actions → Variables** and add:
   - `CLOUD_API_URL` = `https://<your-service-name>.onrender.com`
   - `CLOUD_WS_URL` = `wss://<your-service-name>.onrender.com/ws`
2. Trigger the release build:
   - Go to **GitHub → Actions → Build and Publish Windows Installer → Run workflow** (enter tag `v0.1.0`), or
   - Push a tag: `git tag v0.1.0 && git push origin v0.1.0`.
3. Open your repo's **Releases** page and share the `Factory Commit-0.1.0-win-x64.exe` download link!

> **SmartScreen note:** Because the installer is unsigned (free), Windows shows *"Windows protected your PC"* on first run. Users click **More info → Run anyway** to install.

### Building the `.exe` Locally (Optional)
```powershell
cd desktop
$env:VITE_API_BASE_URL = "https://<your-service-name>.onrender.com"
$env:VITE_WS_URL = "wss://<your-service-name>.onrender.com/ws"
$env:VITE_USE_MOCKS = "false"
npm run dist
```
The installer is created in `desktop/release/`.
