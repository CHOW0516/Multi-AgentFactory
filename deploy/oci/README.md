# Deploying Factory Commit Backend to Oracle Cloud (OCI Container Instances)

This guide replaces Render with **OCI Container Instances** while keeping **Supabase** (PostgreSQL) and **CloudAMQP** (RabbitMQ).
The existing `deploy/render/Dockerfile` and `deploy/render/start.sh` work without modification.

**Before replacing an instance**, audit older originals with `python -m app.document_storage` on an instance that still has the files. Use the [recovery runbook](../../docs/RUNBOOK.md) to import trusted legacy files and validate a database restore. The container's local document directory is a replaceable cache only after that audit passes. The Compose backup scheduler is separate from OCI. Arrange independent database backups and retain the mailbox encryption key separately.

---

## 1. Create an OCIR Repository & Auth Token

1. In OCI Console → **Developer Services → Container Registry**, note your **Namespace** (e.g. `ax1234567890`) and **Region Key** (e.g. `sin` for Singapore, `iad` for Ashburn).
2. Create a repository named `factory-commit-api` (Private or Public).
3. Go to **Profile (top right) → My Profile → Auth Tokens → Generate Token** and save the token (used as `OCI_AUTH_TOKEN`).

---

## 2. Create an OCI API Key (for Auto-Restart from GitHub Actions)

1. Go to **My Profile → API Keys → Add API Key → Generate API Key Pair**.
2. Download the private key (`.pem`) and click **Add**.
3. Copy the shown values: `user` (`OCI_USER_OCID`), `tenancy` (`OCI_TENANCY_OCID`), `fingerprint` (`OCI_FINGERPRINT`), and `region` (`OCI_REGION`, e.g. `ap-singapore-1`).

---

## 3. Add GitHub Repository Secrets

In GitHub → **Settings → Secrets and variables → Actions → Secrets**, add:

| Secret | Example / Where to find |
| :--- | :--- |
| `OCI_REGION_KEY` | `sin` (3-letter OCIR region key) |
| `OCI_NAMESPACE` | Tenancy Object Storage namespace |
| `OCI_USERNAME` | Your OCI username (e.g. `oracleidentitycloudservice/you@email.com`) |
| `OCI_AUTH_TOKEN` | Auth token from Step 1 |
| `OCI_USER_OCID` | `ocid1.user.oc1..` from Step 2 |
| `OCI_TENANCY_OCID` | `ocid1.tenancy.oc1..` from Step 2 |
| `OCI_FINGERPRINT` | API key fingerprint from Step 2 |
| `OCI_REGION` | Full region identifier, e.g. `ap-singapore-1` |
| `OCI_PRIVATE_KEY` | Full contents of the downloaded `.pem` file |
| `OCI_CONTAINER_INSTANCE_ID` | Container Instance OCID (add after Step 4) |

*(Optional)* If you use an **ARM (`CI.Standard.A1.Flex`)** shape instead of x86 (`CI.Standard.E4.Flex`), add a **Repository Variable** (not secret) named `OCI_IMAGE_PLATFORM` = `linux/arm64`.

Run the **Deploy Backend to Oracle Cloud (OCI)** workflow once manually from the **Actions** tab so `:latest` exists in OCIR before Step 4.

---

## 4. Create the OCI Container Instance

In OCI Console → **Developer Services → Containers & Artifacts → Container Instances → Create container instance**:

- **Shape:** `CI.Standard.E4.Flex` (x86, default) or `CI.Standard.A1.Flex` (ARM) — recommended **1 OCPU, 2 GB RAM**.
- **Networking:** Place in a VCN subnet with internet egress (to reach Supabase, CloudAMQP, and LLM APIs).
- **Container image:** `<region-key>.ocir.io/<namespace>/factory-commit-api:latest`
  - Set **Image pull policy** to **Always** (so restarts pull the newly pushed `:latest`).
  - If your OCIR repo is private, add an **Image pull secret** using `<namespace>/<username>` + your Auth Token.
- **Environment variables:**
  - `EMBED_WORKERS=true`
  - `APP_MODE=demo`
  - `SEED_DEMO_ON_START=true` only for a fresh demo database. For production, use `APP_MODE=production` and omit demo seeding. Empty production databases receive only the initial administrator.
  - `PORT=10000`
  - `IMAP_HOST=`
  - `CORS_ALLOWED_ORIGINS=app://.,http://localhost:5173` *(add your web URL if applicable)*
  - `JWT_SECRET=<random-long-secret>`
  - `ADMIN_EMAIL=admin@factory.local`
  - `ADMIN_INITIAL_PASSWORD=<your-password>`
  - `DATABASE_URL=postgresql+asyncpg://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?ssl=require`
  - `RABBITMQ_URL=<cloudamqp-amqps-url>`
  - `AI_API_KEY=<your-key>`
  - `LLM_DAILY_COST_LIMIT_USD=2.0`

After creation, copy the **Container Instance OCID** into the `OCI_CONTAINER_INSTANCE_ID` GitHub secret.

---

## 5. Expose HTTPS & WebSockets (`/ws`)

1. Create an **OCI Flexible Load Balancer** (10 Mbps is included in OCI Always Free) in a public subnet.
2. Add your Container Instance's private IP + port `10000` to the backend set, with **HTTP health check** on `/api/health`.
3. Add an **HTTPS listener (port 443)** with your SSL certificate (OCI Certificates or Cloudflare Origin CA). WebSockets (`/ws`) work automatically over the OCI Load Balancer.
