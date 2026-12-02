# Read-only OpenPLC fixture

For the eight-machine program and the adapter configuration for your own OpenPLC Runtime v4.4.0, see the [OpenPLC demo floor guide](demo-floor/README.md).

Run from `D:\Projects\maf-wt\plc-modbus` on `feat/plc-modbus`. Nothing here targets the shared `factory-commit` project. The overlay is opt-in (`--profile plc`) and publishes no PLC ports. Use the disposable base below; the normal main compose file publishes operational ports and is not the test base.

Read [SIGNALS.md](SIGNALS.md) for the exact runtime, signals and rollback constraints. **Shared interface requests must be integrated before the normal adapter image can run.** The validation candidate applies those requests inside a separate image, without changing shared worktree files. It is not a production image.

## Build the IEC program headlessly

Node >=22, npm, git and Python are build tools only. Vendor/generated files and ZIPs are ignored.

```powershell
New-Item -ItemType Directory -Force plc/vendor | Out-Null
git clone https://github.com/Autonomy-Logic/STruCpp.git plc/vendor/strucpp
git -C plc/vendor/strucpp checkout 8221b679f78dc1f625203ecbbbeaa54a02c32a47
Push-Location plc/vendor/strucpp
npm ci --ignore-scripts --no-audit --no-fund
npm run build:tsc-only
Pop-Location
node plc/build.mjs
python plc/package.py
```

`build.mjs` uses the compiler API to include generated_debug.cpp, which its simple CLI does not write. The broader `npm run build` failed on Windows with an absolute-path ESM URL error; the explicit TypeScript build succeeded. The runtime compiles the ZIP through its authenticated v4 API. There is no old web UI or v3 IEC-to-C upload.

## Disposable validation

Create ignored local secrets without printing them:

```powershell
@'
from pathlib import Path
import secrets
Path('plc/.env.e2e').write_text('PLC_TEST_JWT='+secrets.token_urlsafe(48)+'\nPLC_TEST_ADMIN_PASSWORD='+secrets.token_urlsafe(24)+'\n')
'@ | python -
docker build -t maf-backend:plc backend
docker build -f plc/Dockerfile.integration -t maf-backend:plc-candidate .
docker build -t maf-openplc:plc plc
$plcCompose = @('--project-directory', '.', '--env-file', 'plc/.env.e2e', '-p', 'maf-plc', '-f', 'plc/compose.e2e.yml', '-f', 'docker-compose.plc.yml', '-f', 'plc/compose.candidate.yml', '--profile', 'plc')
docker compose @plcCompose config --quiet
docker compose @plcCompose up -d --no-build postgres rabbitmq openplc api agent-monitoring agent-maintenance
docker compose @plcCompose exec -T api python /plc/provision.py
docker compose @plcCompose exec -T api python /plc/verify_e2e.py prepare
docker compose @plcCompose up -d --no-build plc-adapter
```

The database, broker, program and machines are synthetic and isolated. No host ports are published. `prepare` runs once on a fresh database. Provisioning alone uses HTTPS and starts the program. Test credentials/tokens are not logged. The runtime uses a self-signed certificate on the fixture network; production certificate policy is outside this fixture.

Allow a scan/poll and broker delivery between each action and assertion:

```powershell
docker compose @plcCompose exec -T api python /plc/verify_e2e.py live
docker compose @plcCompose exec -T api python /plc/verify_e2e.py counter
docker compose @plcCompose exec -T openplc touch /var/run/runtime/fault-0
docker compose @plcCompose exec -T api python /plc/verify_e2e.py fault
docker compose @plcCompose exec -T openplc rm /var/run/runtime/fault-0
docker compose @plcCompose exec -T api python /plc/verify_e2e.py recovered
docker compose @plcCompose restart openplc
docker compose @plcCompose exec -T api python /plc/verify_e2e.py live
docker network disconnect maf-plc_plc-private maf-plc-openplc-1
docker compose @plcCompose exec -T api python /plc/verify_e2e.py disconnected
docker network connect --alias openplc maf-plc_plc-private maf-plc-openplc-1
docker compose @plcCompose exec -T api python /plc/verify_e2e.py live
docker port maf-plc-openplc-1
```

Assertions inspect persisted events, job counters, maintenance records, notifications and authenticated HTTP `/api/floor`. Marker inputs require no Modbus writes. A restart resets the IEC lifetime values; a container recreation also needs provisioning again. The runtime volume preserves authentication/test markers, not the library under `/workdir/build`.

Docker did not grant real-time scheduling; the fixture ran under default scheduling. No hard real-time performance claim is made.

## Tests and image parity

Use a separate database in the disposable server. Pytest drops/recreates only this test database, never `factory_plc`.

```powershell
docker run --rm --network maf-plc_default -e TEST_DATABASE_URL=postgresql+asyncpg://factory:factory@postgres:5432/factory_test_plc maf-backend:plc-candidate pytest -q tests/plc tests/orchestrator/test_floor_queries.py tests/orchestrator/test_operations.py tests/domain/test_real_data_fixes.py
docker run --rm maf-backend:plc ruff check app/agents/plc app/agents/monitoring/__init__.py app/models/factory.py app/api/machine_ops.py migrations/versions/0010_plc_telemetry.py tests/plc --output-format concise
```

Tests use real Postgres, an in-memory broker and a recording TCP fake for Modbus failure/rollover cases. The fake records every function code and proves zero writes. The separate compose run uses real OpenPLC, RabbitMQ, consumers and HTTP.

Prove `power` on **maf-backend:plc** with its unmodified shared interfaces, forwarding secret environment names:

```powershell
$env:JWT_SECRET = ((Get-Content plc/.env.e2e | Where-Object { $_.StartsWith('PLC_TEST_JWT=') }) -replace '^PLC_TEST_JWT=', '')
$env:ADMIN_INITIAL_PASSWORD = ((Get-Content plc/.env.e2e | Where-Object { $_.StartsWith('PLC_TEST_ADMIN_PASSWORD=') }) -replace '^PLC_TEST_ADMIN_PASSWORD=', '')
docker run --rm --network maf-plc_default -v "${PWD}/plc:/plc:ro" -e JWT_SECRET -e ADMIN_INITIAL_PASSWORD -e ADMIN_EMAIL=plc-test@example.invalid -e DATABASE_URL=postgresql+asyncpg://factory:factory@postgres:5432/factory_plc -e RABBITMQ_URL=amqp://factory:factory@rabbitmq:5672/ maf-backend:plc python /plc/verify_e2e.py power
```

Expected: `Power reading accepted through validated event.machine.raw and persisted: 3.25 kW`. This is a synthetic parity probe, not a PLC measurement.

After evidence is recorded, remove only this disposable project's resources:

```powershell
docker compose @plcCompose down --volumes
```

Keep `.env.e2e` private. Nothing here invokes Gmail, deploys, merges, pushes, edits UI or changes the shared stack.
