# Runbook

How to run, stop, back up and restore the system, and what to do when it is down.
All commands run from the repository root on the server machine.

## 1. First start

```bash
cp .env.example .env          # then fill in every "change-me" value and AI_API_KEY (Grafilab)
docker compose up -d postgres rabbitmq greenmail
docker compose run --rm migrate
docker compose run --rm seed  # demo data + the admin user from ADMIN_EMAIL / ADMIN_INITIAL_PASSWORD
docker compose up -d
```

Check it is healthy:

```bash
docker compose ps                         # every service "running" or "healthy"
curl http://localhost:8000/api/health     # {"status":"ok","database":true,...}
```

The steps above are for an empty demo environment. Do not seed an existing database.
For production, use `APP_MODE=production`, disable the simulator and test mailbox, and verify
the actual machine data sources. For the shared inbox, set `MAIL_SOURCE=gmail` on the API and
workers and complete [Gmail setup](google-mail.md). Follow the [PO acceptance checks](po-release.md)
before directing customer mail to the installation.

## 2. Daily start and stop

| What | Command |
|---|---|
| Start everything | `docker compose up -d` |
| Stop everything (data is kept) | `docker compose stop` |
| Restart one agent | `docker compose restart agent-planning` |
| See logs of one service | `docker compose logs -f --tail 200 orchestrator` |
| Update to a new version | `git pull && docker compose build && docker compose up -d` (the API runs migrations on start) |

Never use `docker compose down -v`: `-v` deletes the database volume.

Messages are never lost while an agent is stopped. They wait in RabbitMQ and are handled when it
starts again. Failed messages end up in a `<queue>.dlq` queue; check them in the RabbitMQ UI at
http://localhost:15672.

## 3. Demo mode

Only when `APP_MODE=demo`:

| What | Command |
|---|---|
| Send one demo PO now | `docker compose run --rm simulator python -m app.simulator send-po` |
| Wipe everything and re-seed | `docker compose stop simulator && docker compose run --rm seed python -m app.simulator reset && docker compose start simulator` |
| Change how often POs arrive | `SIM_PO_INTERVAL_SECONDS` in `.env`, then `docker compose up -d simulator` |

About one demo PO in three has a deliberate mistake (wrong revision, different quantity or price,
or a date like `12/05/26` that can be read two ways) so the field check has something to catch.
The demo PDFs come in five layouts, including a "faxed" one that is tilted and noisy.

## 4. Backups ｜ 数据持久化与备份

**The database is the primary record.** New POs, drawings and demo PDFs store their bytes in PostgreSQL. A downloaded legacy Gmail original is also saved after sender and message checks. Local files are a cache except for older documents without database copies and simulator sidecars.

**数据库是主要存储位置。** 新订单、图纸和演示 PDF 都会保存到数据库。旧文件有些只在本地，替换容器或迁移前应先检查，确认原件完整。旧版 Gmail 邮件附件经核对后也会保存到数据库。

Run the first command against the current installation before replacing its document volume. It reports missing database copies and exits nonzero if any exist. Take a backup and verify the volume is trusted before using the second command. It imports local files with matching IDs and types, checks known drawing hashes, skips unavailable files and never overwrites stored originals. Repeat the audit until there are no gaps. If originals are missing, recover them from the source or an older trusted copy.

```bash
docker compose run --rm --no-deps api python -m app.document_storage
docker compose run --rm --no-deps api python -m app.document_storage --apply
```

For Compose, the backup service runs on startup and on `BACKUP_CRON` (hourly by default). Set `BACKUP_HOST_PATH` to a durable host directory, preferably a separate disk. The default is `./backups`. Keep the application document mount at `/data/documents`. Recreate the backup service after upgrading its Compose configuration.

```bash
docker compose up -d --force-recreate backup
docker compose run --rm --no-deps backup once
docker compose logs backup
sh scripts/restore.sh
```

Each completed UTC snapshot directory contains `factory.dump`, `documents.tar.gz` and `SHA256SUMS`. Keep the three files together. Only completed regular snapshots rotate under `BACKUP_KEEP` (default 72). Manage old flat file pairs and safety snapshots separately. Check the last successful timestamp and disk space daily. An incomplete `.building.*` directory after a crash is not a restore point.

**Keep a second protected copy off the machine.** The archive contains sensitive customer and account data. Use restricted storage and encrypted off-site copies. Store the mailbox encryption key separately so restored credentials can be read. Checksums detect accidental damage. Only restore trusted dumps. The Compose scheduler does not run on OCI or Render. For a hosted database arrange independent backups and point-in-time recovery, rehearse a restore into an isolated database and run the document audit there before cutover.

**本机备份无法防止整台机器损坏。** 请将整套快照加密复制到独立存储，邮箱密钥另行保管。云端部署不会自动运行 Compose 备份服务，需要单独配置数据库备份，定期在隔离环境验证恢复。

## 5. Restore ｜ 恢复演练与正式恢复

Replace `NAME` with the directory name from the listing. Legacy `factory-YYYYMMDD-HHMMSS.dump` names require their matching document archive. They have no original checksums. Use a POSIX shell for the wrapper. Verification also works directly from PowerShell with the Compose command below. It needs permission to create a temporary database and room for a second database, staged dump and extracted documents.

```bash
docker compose run --rm --no-deps recovery verify NAME
```

Verify restores the dump into a scratch database, checks schema and documents, compares available copies byte-for-byte by digest and removes the scratch database. It leaves the target database and document volume alone. Run at least monthly and after changing the schema. The synthetic drill uses an offline PostgreSQL instance, no live credentials and no existing volumes.

```bash
tar -cf - scripts/backup.sh scripts/recover.sh scripts/test-recovery.sh scripts/restore.sh | docker run -i --rm --network none --user postgres -w /tmp postgres:16-alpine sh -c 'tar -xf - && sh scripts/test-recovery.sh'
```

**Preferred recovery into a separate stack.** Use a separate Compose project, isolated database, unused ports, fresh volumes, and no external integrations. Start only PostgreSQL. Leave the API and workers stopped. The following command refuses a populated database or volume. Inspect orders, reservations, audit records, PDFs and drawings before connecting clients.

```bash
docker compose run --rm --no-deps recovery into-empty NAME --yes
```

**In-place replacement loses changes after the snapshot and purges application queues.** Use a maintenance window, verify the selected Compose project and stop external writers. Keep RabbitMQ and PostgreSQL running. The wrapper checks the snapshot before downtime, stops running workers and the backup schedule, takes an unrotated safety copy and checks the snapshot again. It requires matching schema versions. It copies missing files without overwriting conflicting originals, then restores the database in one transaction. A failure can leave extra files, or a committed database if queue cleanup failed. Inspect logs and reconcile state before restarting stopped services. Avoid restoring an old snapshot against a live mailbox until you have reconciled possible sends.

```bash
sh scripts/restore.sh NAME --verify
sh scripts/restore.sh NAME --yes
```

**优先在空环境演练。** `verify` 只在临时数据库验证，`into-empty` 只允许恢复到空数据库和空文件卷。原地恢复会覆盖备份时间之后的业务变更，并清空相关消息队列。操作前暂停外部写入，确认项目和快照。失败后先检查日志，核对库存、排程和已发邮件，避免重复发货或发信。

## 6. When the system is down: paper fallback

The factory keeps working without the system. Keep a printed stack of these forms at the store,
the planning desk and QC.

**Store slip** (one line per movement):
date and time · material code · quantity (+ in, − out) · type (receive / issue / scrap / return /
adjust) · order or PO number · name · slip number

**Order sheet** (one per new PO): PO number · customer · part and revision · quantity · price ·
due date · who checked it · manager's signature for approval

**Machine sheet** (one per machine per shift): start and stop times · order number · good count ·
scrap count · breakdowns (from / to / reason)

**QC sheet**: order number · sample count · pass / fail · inspector

Rules while down:

- The manager signs the order sheet instead of approving in the app. Sales confirms the price to
  the customer as usual, from the quotation file.
- Planners book machines on the whiteboard; do not promise new dates you cannot check.
- Keep all slips in one tray, in time order.

## 7. Entering back-dated records after an outage

When the system is back, enter the paper slips **oldest first**, before starting any new work.

- **Stock movements**: Materials → Stock movement. Enter each store slip. Put the slip number in
  *Reference* and write `Paper slip, happened <date time>` in *Reason*. The movement keeps today's
  entry time, but the stock balance comes out right because it is the sum of all movements.
  Finish with a cycle count of the materials you touched, so the system and the shelf agree.
- **Orders that arrived while down**: forward or re-upload each PO so the Order agent extracts it.
  If the manager already signed the paper order sheet, approve it in the app and write
  `Approved on paper <date>` in the comment, so the audit log shows the real approval.
- **Machine and QC sheets**: enter breakdowns on the Machines page and QC results on the Quality
  page, with the real times from the sheet.
- After everything is entered, check open orders on the Orders page. Report any breakdown you entered
  so the orchestrator re-plans the affected orders; a plan that no longer fits comes back to the
  approval inbox as a replan.

## 8. Common problems

### After a restart or restore ｜ 恢复后的检查

- `GET /api/live` checks that the API can answer. `GET /api/health` checks PostgreSQL and returns HTTP 503 on failure.
- `GET /api/ready` checks for consumers on the order, material, planning, monitoring and orchestrator queues, plus pending order or orchestration events older than five minutes. HTTP 503 means investigate before resuming writes. Call this probe from operations monitoring, not on every user request. It opens an independent RabbitMQ connection. A connected worker can still be stuck, so also confirm that a test order progresses.
- 服务能打开不代表可以正常接单。先确认数据库、消息队列和待发布事件正常，再用测试订单验证实际流程。若返回 503，先查数据库和各智能体日志，避免重复提交。

| Symptom | What to check |
|---|---|
| App says "cannot reach server" | `curl http://localhost:8000/api/health`; `docker compose ps`; firewall on port 8000 |
| New POs are not picked up | `docker compose logs agent-order`; IMAP settings in `.env`; mailbox password |
| An order is stuck in one state | Orders page → timeline shows the last message; check that agent's logs and its `.dlq` queue |
| "Daily AI cost limit reached" | Raise `LLM_DAILY_COST_LIMIT_USD` in Settings, or wait until tomorrow; PO extraction still works |
| Database full or slow | `docker system df`; prune old backups; check `BACKUP_KEEP` |
| Forgot a password | An admin resets it in Settings → Users. If no admin can sign in, contact the developer; do not edit the database by hand |

## AI provider and models

The AI runs on Grafilab through its OpenAI-compatible API (`AI_BASE_URL`, `AI_API_KEY` in `.env`).
`AI_MODEL` is the default model for every agent. Set `AI_MODEL_<AGENT>` (`ORCHESTRATOR`, `ORDER`, `PLANNING`,
`MATERIAL`, `QUALITY`, `MAINTENANCE`, `MONITORING`) to give one agent its own model; empty means `AI_MODEL`.
To change a model, edit `.env` and run `docker compose up -d` (no rebuild). Put each model's price in
`AI_PRICES` so the cost log and the daily limit are right; a model without a price counts as 0.

## Desktop release

The main branch runs regression and recovery checks. Oracle publishing requires a manual workflow dispatch on main with `deploy_oci` enabled. The Render Blueprint sets automatic deployments to wait for checks. For services managed manually, verify **Settings → Auto-Deploy → After CI Checks Pass** in Render. After rollout, run `python scripts/check-render.py <full-commit-sha>` from the repository root. This checks the running API revision, database, consumers, event backlog and hosted build availability. It cannot confirm backup retention. Verify that separately with the database provider.

主分支运行回归和恢复测试。Oracle 发布需要在主分支手动启用 `deploy_oci`。Render 蓝图设置为检查通过后部署。手动管理的服务需在 Render 控制台核实自动部署选项。部署后运行 `python scripts/check-render.py <完整提交哈希>`，检查线上版本、数据库、消费者、事件积压和应用构建。备份保留情况需另向数据库服务商核实。

Use a new, increasing tag such as `v0.2.0` to trigger Windows packaging. The release tag sets the app version. Set `CLOUD_API_URL` to the intended HTTPS API. Use a public GitHub release reachable from pilot PCs. Do not publish a test-server build to the pilot feed.

推送到 main 且符合后端路径条件时，OCI 流程运行测试再部署。已安装的桌面端不会因此更新。发布 Windows 版本时使用递增的版本标签，例如 `v0.2.0`。确认 API 地址为目标环境，试用电脑可访问 GitHub 发布页。测试环境的安装包不要放到正式更新渠道。

For signed updates configure repository secrets `WIN_CSC_LINK` (signing certificate) and `WIN_CSC_KEY_PASSWORD`, plus the matching repository variable `WINDOWS_PUBLISHER_NAME`. With no signing configuration only the manual installer is published. Keep the publisher identity stable. Install the first signed version manually on a test PC. Publish a higher signed version with its installer, blockmap and latest.yml. Verify the newer version is downloaded at startup or on the six-hour check and installed after normal exit. Reopen and verify version, login and connectivity. Keep the last working installer for recovery. Test the previous API/client pair against an isolated restore before rollback.

签名自动更新需要配置证书、密码及一致的发布者名称。未配置时仅提供手动安装包。旧版需手动安装首个带签名更新功能的版本。发布更高的签名版本后，在测试机确认启动或每六小时检查一次，正常退出后安装，重新打开核对版本、登录及连接。保留上版安装包，回退前在隔离恢复环境验证旧客户端和后端兼容性。
