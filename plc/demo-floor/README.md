# Connect OpenPLC to Factory Commit

This guide connects an existing **OpenPLC Runtime v4.4.0 on Windows** to the Factory Commit demo. The independent **Eight Machine Demo** program models all eight seeded machines as operator-operated press-to-stroke stations (`Force True` on `start_*` counts `+1` part, sets the machine `Running`, and returns to `Idle` automatically after 2 minutes without a new stroke; `Release Force` snaps `start_*` back to `FALSE` with zero extra count, plus per-machine Fault/E-stop inputs and live heartbeats). Use a simulator instance and keep its Modbus listener local.

The Editor manages the runtime over HTTPS on port `8443`. The app reads Modbus TCP on port `1502` using unit ID `1` and function code `03` (read holding registers). The Docker adapter reaches the Windows host at `host.docker.internal:1502`.

## 1. Check the prerequisites

- Install and start OpenPLC Runtime v4.4.0 and OpenPLC Editor v4. Have an existing runtime account with permission to upload a program.
- Start Docker Desktop. To build the program and run the app locally, install Git, Node.js 22 or later with npm, and Python 3.12.
- Work from the root of this repository. For a fresh checkout, create `.env` from `.env.example`, fill in the local database, RabbitMQ, and login settings, and set `APP_MODE=demo`. Keep the database and RabbitMQ credentials consistent with their URLs. Reuse the existing `.env` for an app that is already configured.
- Save a copy of the current editable OpenPLC project, the previous deployable program, and the runtime plugin settings before uploading the demo. Keep the original project in a separate folder. The demo upload replaces the running program and applies its own Modbus plugin configuration.

## 2. Build the OpenPLC demo

Install the pinned STruC++ compiler once from the repository root in PowerShell. If `plc/vendor/strucpp` already exists, start with the checkout command.

```powershell
New-Item -ItemType Directory -Force plc/vendor | Out-Null
git clone https://github.com/Autonomy-Logic/STruCpp.git plc/vendor/strucpp
git -C plc/vendor/strucpp checkout 8221b679f78dc1f625203ecbbbeaa54a02c32a47
Push-Location plc/vendor/strucpp
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run build:tsc-only
Pop-Location
```

Build and package the eight-machine program.

```powershell
node plc/build.mjs --demo-floor
python plc/package.py --demo-floor
```

| File | Use |
| --- | --- |
| [`plc/demo-floor/machines.st`](machines.st) | Editable IEC Structured Text source for the eight-machine simulation |
| `plc/demo-floor/generated/editor-project.zip` | Editable OpenPLC Editor project for the setup below |
| `plc/demo-floor/program.zip` | Program bundle for the authenticated Runtime v4 upload API |

The ZIP files are generated locally. The build commands recreate them from the checked-in source.

## 3. Upload and start the demo in OpenPLC Editor

1. Extract `editor-project.zip` into its own folder. In OpenPLC Editor, choose **Open → Local project** and select the folder that contains `project.json`.
2. Under **Device → Configuration**, select **OpenPLC Runtime v4** and enter `127.0.0.1` as the IP address. Click **Connect** and sign in to the runtime. A new Editor project can ask you to sign in again.
3. In **Build options**, choose **Build and upload**. Wait for compilation and upload to finish. If the PLC shows **Stopped**, start it using the runtime controls.
4. Back in PowerShell, check that the running program opened its native Windows Modbus listener.

   ```powershell
   Test-NetConnection 127.0.0.1 -Port 1502
   ```

   Expect `TcpTestSucceeded : True`. The Editor connects through port `8443` and can show as connected even when the program is stopped and Modbus port `1502` is closed.

## 4. Connect the app and switch the demo machines

Start or update the local API, Monitoring Agent, and Maintenance Agent from this checkout. The API applies database migrations on startup.

```powershell
docker compose up -d --build --wait api agent-monitoring agent-maintenance
Invoke-RestMethod http://127.0.0.1:8000/api/health
```

On a fresh demo database, seed the demo data once. If the existing app already has the eight machines listed below, skip the seed command.

```powershell
docker compose --profile tools run --rm seed
```

From the same PowerShell session, run each command below in order and stop if any command fails.

```powershell
$plcCompose = @('-f', 'docker-compose.yml', '-f', 'docker-compose.plc-demo.yml', '--profile', 'plc-demo')
docker compose @plcCompose build plc-demo-setup
docker compose @plcCompose run --rm plc-demo-setup prepare /plc-config
docker compose @plcCompose run --rm plc-demo-setup probe /plc-config
docker compose @plcCompose run --rm plc-demo-setup enable /plc-config
docker compose @plcCompose up -d plc-adapter
```

- `prepare` matches the eight machine codes to IDs in your database. It saves the generated mapping in `plc/demo-floor/local/machines.json` and captures the previous telemetry sources in `plc/demo-floor/local/sources.json`. Keep these local files for rollback.
- `probe` reads all eight register blocks from the Docker network and verifies that their heartbeats advance. Expect `PLC demo probe completed for 8 machines.`
- `enable` probes again and switches the eight mapped machine records to PLC telemetry. The adapter then reads from the configured runtime. If the runtime or mapping check fails, the command leaves the machine sources as they were.

## 5. Verify the Factory Floor

Use the app in API mode. To start the web version, run these commands in a separate PowerShell window from the repository root.

```powershell
Set-Location desktop
npm.cmd ci --include=dev
$env:VITE_USE_MOCKS = 'false'
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8000'
$env:VITE_WS_URL = 'ws://127.0.0.1:8000/ws'
npm.cmd run dev:web
```

1. Open the URL printed by Vite, sign in with your factory app account, and open **Factory Floor**.
2. All eight machines start **Idle** with live heartbeats (`telemetry.source: plc` and `telemetry.state: live` in `/api/floor` or via Ping's PLC status).
3. In OpenPLC Editor, open the **`main`** Ladder Diagram, start the **Debugger** (live monitor), and trigger strokes directly on the Ladder Diagram:
   - **One press = one stroke (`Force True` -> `Release Force`):** right-click a machine's Start contact (e.g., `start_lathe_01`) → **Force True** to count **+1 part**, turn the `running_lathe_01` coil green (`Running` on Factory Floor), and reset the **2-minute (120 s) inactivity timer**. Then right-click → **Release Force** (it automatically snaps back to `FALSE` within 0.2 s with **zero extra count**, ready for the next `Force True`). Clicking **Force False** also never adds a count.
   - **Auto-idle after 2 minutes stopped:** if the operator stops stroking for 2 minutes (120 s), the machine automatically returns to **Idle** (`running_lathe_01` turns off) without losing its count.
   - **Trigger a fault / alarm code:** right-click a machine's Fault contact (e.g., `fault_laser_01`) → **Force True** for `#1 E-Stop triggered` (sets machine `down`, drops power to `0 kW`, and ignores strokes), or set `fault_code_laser_01` in the debugger watch table to `1` (E-Stop), `2` (Motor overload), `3` (Tool/workpiece jam), `4` (Safety guard open), `5` (Overtemperature), or `6` (Drive fault); right-click → **Release Force** (or reset `fault_code_*` to `0`) to recover to `Idle`.
   - **Test Energy overload alerts:** right-click a machine's `power_spike_*` contact → **Force True** while running to simulate a `+50%` power overload (reported in `%QW(base+6)` at `0.01 kW` resolution) and trigger Energy abnormal power alerts; **Release Force** returns to normal kW.
4. To verify **Parts recorded** on an order, use a machine with an active locked scheduled job. The adapter establishes a baseline for that job before adding new strokes.

On a disposable demo, you can stop the OpenPLC program while leaving the adapter running. The app should report a disconnected or stale PLC feed and keep displaying the last known machine status. Start the same program again and verify that the feeds recover.

## Machine, input, and register map

| Channel | Machine | Start button | Fault / E-stop | Modbus start address (zero-based) |
| ---: | --- | --- | --- | ---: |
| 0 | LATHE-01 | `start_lathe_01` | `fault_lathe_01` | 0 |
| 1 | LATHE-02 | `start_lathe_02` | `fault_lathe_02` | 8 |
| 2 | MILL-01 | `start_mill_01` | `fault_mill_01` | 16 |
| 3 | MILL-02 | `start_mill_02` | `fault_mill_02` | 24 |
| 4 | LASER-01 | `start_laser_01` | `fault_laser_01` | 32 |
| 5 | BRAKE-01 | `start_brake_01` | `fault_brake_01` | 40 |
| 6 | QC-01 | `start_qc_01` | `fault_qc_01` | 48 |
| 7 | PACK-01 | `start_pack_01` | `fault_pack_01` | 56 |

The program uses `%QW0` through `%QW63` with protocol v2 signature `19784` (backward-compatible v1 signature `19782` is still accepted by the adapter). Each 8-word channel contains: `[0] run (0/1)`, `[1] fault_code (0=ok, 1..6=structured alarm)`, `[2] heartbeat (1 Hz)`, `[3] signature (19784)`, `[4] count_hi`, `[5] count_lo`, `[6] power_ckw (0.01 kW units)`, and `[7] channel_id`. The adapter verifies the signature and channel ID before accepting readings.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| OpenPLC Editor connects but port `1502` fails | Confirm the runtime has started **Eight Machine Demo** and the Modbus server uses `127.0.0.1:1502`. The older one-machine project has a different register map. |
| Windows reaches port `1502` but the Compose probe fails | The container needs `host.docker.internal` to reach the Windows host. Its own `127.0.0.1` points back to the container. Verify Docker Desktop’s host access from the same network. |
| Probe reports a register layout or heartbeat mismatch | Rebuild and upload the demo, then check that the active program exposes 64 holding words with unit ID `1` and that its program is running. |
| `prepare` reports missing machines | Verify the app is using the intended demo database and seed a fresh demo database if needed. Keep an existing database intact while checking its configuration. |
| The probe passes but statuses or maintenance stay unchanged | Verify `enable` succeeded and check `docker compose @plcCompose logs --tail 100 plc-adapter agent-monitoring agent-maintenance`. Confirm the frontend uses API mode. |
| Vite is unavailable | Run `npm.cmd ci --include=dev` successfully inside `desktop` before starting the frontend. |

For an OpenPLC container that publishes `127.0.0.1:1502:502`, build with `node plc/build.mjs --demo-floor --listen-host 0.0.0.0 --listen-port 502`, package again, and deploy the rebuilt artifact. The app still connects to the host port `1502`. If your published port differs, set `PLC_DEMO_PORT` before running the Compose commands. To target a different Compose-reachable host, set `PLC_DEMO_HOST` to that address.

If Docker Desktop cannot reach the Windows loopback listener, you can run the Python adapter directly on Windows. Use Python 3.12 with `backend/requirements.txt` installed, run from the repository root with `backend` on `PYTHONPATH`, and set `DATABASE_URL` and `RABBITMQ_URL` to your stack’s Windows-reachable endpoints. Set `PLC_HOST=127.0.0.1`, `PLC_PORT=1502`, and `PLC_MAPPING_FILE` to the absolute path of the generated `machines.json`. Use this same environment for the setup CLI’s `probe` and `enable` commands, then run `python -m app.agents.plc`. Run one adapter for the mapped machines.

## Roll back

With the same Compose overlay and database used for setup, stop the adapter and restore the previous machine sources.

```powershell
$plcCompose = @('-f', 'docker-compose.yml', '-f', 'docker-compose.plc-demo.yml', '--profile', 'plc-demo')
docker compose @plcCompose stop plc-adapter
docker compose @plcCompose run --rm plc-demo-setup restore /plc-config
```

Open your saved original project in the Editor, connect to the runtime, and upload or reload the original program and plugin settings. Start it and verify its original signals before resuming your previous simulation. The app rollback restores each saved telemetry-source setting and retains the events, maintenance records, and counts already recorded during the demo.
