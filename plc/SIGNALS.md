# Machine signals and deployment record

## Verified runtime and official sources

- Official repository: https://github.com/Autonomy-Logic/openplc-runtime
- Runtime **v4.4.0**, tag commit **4bae93003c001e04c1116d1149bdfac87add184a**.
- Official Docker image pinned in `plc/Dockerfile`:
  `ghcr.io/autonomy-logic/openplc-runtime@sha256:b9f9ba95151c40a1eaa761145b71868379df75454453b1b238ce52893844a7ba`.
  Its OCI revision/version labels matched that commit and v4.4.0; `/api/version` returned v4.4.0.
- [Official Docker instructions](https://github.com/Autonomy-Logic/openplc-runtime/blob/4bae93003c001e04c1116d1149bdfac87add184a/docs/DOCKER.md): supported Docker installation, runtime REST service on HTTPS 8443, no browser UI. We used the official image with one local test-input plugin added, rather than the managed host installer.
- [Official API](https://github.com/Autonomy-Logic/openplc-runtime/blob/4bae93003c001e04c1116d1149bdfac87add184a/docs/API.md): authenticate with `/api/create-user` and `/api/login`, upload program.zip via multipart `/api/upload-file`, poll `/api/compilation-status`.
- **Version-specific correction:** the overview [compilation document](https://github.com/Autonomy-Logic/openplc-runtime/blob/4bae93003c001e04c1116d1149bdfac87add184a/docs/COMPILATION_FLOW.md) still describes MatIEC. The executable [v4.4.0 compile.sh](https://github.com/Autonomy-Logic/openplc-runtime/blob/4bae93003c001e04c1116d1149bdfac87add184a/scripts/compile.sh) rejects MatIEC files and requires generated.hpp, C++ sources and STruC++ headers. We followed the executable source and actually compiled successfully.
- Compiler: official https://github.com/Autonomy-Logic/STruCpp at **8221b679f78dc1f625203ecbbbeaa54a02c32a47**, version **0.8.1**. Its [CLI/API documentation](https://github.com/Autonomy-Logic/STruCpp/blob/8221b679f78dc1f625203ecbbbeaa54a02c32a47/docs/CLI.md) and exported `compile()` result supply C++ and debugger tables. `build.mjs` packages those plus runtime headers and an MD5 program identifier.
- [v4.4.0 upload implementation](https://github.com/Autonomy-Logic/openplc-runtime/blob/4bae93003c001e04c1116d1149bdfac87add184a/webserver/plcapp_management.py) updates plugin configuration from `conf/*.json`. It explicitly does **not** auto-start after upload. The test-only provisioner starts the uploaded program once via `/api/start-plc`. The adapter has no HTTP, upload, start, stop or write code.
- [Modbus server source](https://github.com/Autonomy-Logic/openplc-runtime/blob/4bae93003c001e04c1116d1149bdfac87add184a/core/src/drivers/plugins/python/modbus_slave/simple_modbus.py) reads `network_configuration.host/port`, exposes `%QW` through FC3 holding registers, and constructs `ModbusServerContext(devices={1: device}, single=False)`. Thus unit ID **1** comes from the implementation, not an assumed configurable setting.

## Actually deployed in the isolated test

Compose project **maf-plc**, service **openplc**, endpoint **openplc:502**, unit **1**.
The private Docker network was **maf-plc_plc-private**, declared `internal: true`.
No Modbus or runtime API port was published: `docker port maf-plc-openplc-1` printed nothing and port inspection returned `{"8443/tcp":null}`. The e2e API container joined the private network solely for provisioning; the normal overlay connects only OpenPLC and its adapter there.

`machines.st` runs two isolated, simulated machines at one scan/second. Channel 0 runs for 15 of every 20 scans, channel 1 for 12 of 16, unless its fault input is true. Each running scan produces one/two parts respectively. There is no physical machine control or energy measurement.

`lifetime1` and `lifetime2` are UDINT lifetime counters **since program initialization**, exposed as two UINT registers. They reset on runtime restart/program reload; they are deliberately not RETAIN variables. The adapter's reset handling preserves accumulated job progress. Heartbeats are UINT and wrap at 65535 to 0. No simulated power signal is generated; the separate 3.25 kW API test is explicitly synthetic.

| Signal | IEC value | FC | Channel 0 zero-based address | Channel 1 address | Width (16-bit registers) | Signedness / word order | Scaling / units |
|---|---|---|---:|---:|---:|---|---|
| Run | `%QW0`, `%QW8` | 3 | 0 | 8 | 1 | unsigned; 0/1 | 1 / boolean |
| Fault | `%QW1`, `%QW9` | 3 | 1 | 9 | 1 | unsigned; 0/1 | 1 / boolean |
| Heartbeat | `%QW2`, `%QW10` | 3 | 2 | 10 | 1 | UINT16 | 1 / scans, nominally seconds |
| Layout signature | `%QW3`, `%QW11` | 3 | 3 | 11 | 1 | unsigned, fixed 19782 | 1 / identity check |
| Production lifetime | UDINT split to `%QW4/5`, `%QW12/13` | 3 | 4 | 12 | 2 | unsigned UDINT; **high word first**, network big-endian bytes | 1 / parts since program initialization |
| Reserved | `%QW6`, `%QW14` | 3 | 6 | 14 | 1 | unsigned, fixed 0 | 1 / validation |
| Channel identity | `%QW7`, `%QW15` | 3 | 7 | 15 | 1 | unsigned, fixed 0 / 1 | 1 / channel |

All signals are read as a fixed eight-register block at address **0** or **8**, FC3 only. Read the entire block twice consecutively; both blocks must match. Retry the pair once on disagreement, then skip the poll. Signature, channel, booleans, widths and UINT ranges are checked before persistence/publishing. No arbitrary address, FC or decoding configuration is accepted from the mapping file.

| App mapping | Machine UUID | Channel |
|---|---|---:|
| Isolated PLC-1 | `6cefeea1-4513-5b96-8751-504c070c4960` | 0 |
| Isolated PLC-2 | `db52714a-2f87-5720-9bbf-c24992ab0983` | 1 |

`plc/machines.json` is the mapping. Substitute IDs of explicitly opted-in `machines.data_source='plc'` machines for a real installation. Missing, non-PLC, duplicate and unknown channels are rejected. The adapter never creates production machines or changes their source.

## Polling, freshness and counts

Defaults (every signal): `PLC_POLL_SECONDS=1`, per-request `PLC_TIMEOUT_SECONDS=2`, no client retries, `PLC_RECONNECT_SECONDS=2` after a failed poll pass. The adapter serializes client calls; automatic client reconnect is disabled and the loop connects explicitly. Healthy polling resumes at one second. Persistent DB failures stop the process and the compose restart policy restarts it; broker failures retain the outbox intents and retry every second.

`PLC_HEARTBEAT_SECONDS=5`; after initial connect/reconnect, observe heartbeat movement before any status or count. A frozen heartbeat becomes `stale`, a failed read `disconnected`. Neither creates machine `down`. While live: fault takes priority over run; otherwise idle. Status publishes on change and refreshes after `PLC_REFRESH_SECONDS=60` (configuration rejects less than 60). Counts publish only when accumulated progress changes. All event timestamps are timezone-aware UTC. Polls which started before a later committed reading are discarded under the machine lock.

`PLC_MAX_COUNT_STEP=100`. Active jobs use monitoring's existing `slot_for` semantics. First live reading of a slot records a zero baseline, even when raw is nonzero: parts made before first observation are **not counted**. Undercount is permitted; pre-baseline parts are never credited. No active slot means no count. Job changes create a new counter row without changing the old row.

Increasing raw values add their delta; values beyond the maximum step add nothing and retain the old baseline. Three consecutive implausible reads rebaseline without adding parts and notify. Near-UDINT rollover adds only a bounded wrapped delta; other decreases are resets and add only a small raw value (otherwise zero). The accumulated count is bounded by the contract's signed SQL INTEGER. Counter updates and publish intents commit together. Count UUID5 uses exactly `{slot_id}:{accumulated}` with NAMESPACE_URL; statuses use machine/status/UTC sample time, retained through outbox retries.

## Fault injection, restricted to this disposable fixture

Inputs `%IX0.0` / `%IX0.1` are supplied by `test_inputs.py`, which uses the runtime's official SafeBufferAccess API from a background plugin loop. Python plugins use `start_loop`/`stop_loop`; scan-cycle hooks are for native plugins. A local marker `/var/run/runtime/fault-0` or `fault-1` sets the respective input. Creating/removing that marker with `docker compose ... exec openplc touch/rm ...` toggles the input without a Modbus write. The adapter never sees the marker path or controls it. This plugin is for the two test machines only.

## Integration and rollout prerequisites

The current branch's shared `Envelope` lacks sender `plc`, and shared emit/publish APIs cannot preserve supplied IDs. `FloorMachine` also needs its telemetry response field. These are outside this lane's ownership. `integration_candidate.py` contains exact, fail-closed change requests applied **only in an unmounted validation image**, never to another worktree. `Dockerfile.integration` and `compose.candidate.yml` label that candidate explicitly. Real e2e results are against that candidate, not a claim that this lane alone works before shared integration.

Before enabling any PLC machine, integrate those requests plus CONTRACT 0009 notification/permission APIs, re-chain 0010 after 0009, migrate, and deploy the new simulator and monitoring versions together. Older simulators do not respect data_source. The pre-0009 notification fallback uses the current floor audience (active users) and transactionally emits one card per locked health transition; actual persisted dedupe keys/severity/actionable wait for 0009. The code switches to `users_with('floor.view')` and the new notify signature when present.

Forward migration preserves existing machines with server-default `simulator`. Downgrade removes only the new source/health/counter schema; existing machine/business rows survive, but PLC configuration and telemetry baselines are lost. Stop the adapter and export new tables before a non-disposable downgrade. Re-upgrading defaults all sources to simulator, so PLC machines require explicit opt-in again. Downgrade/upgrade was exercised only on disposable test data.

See `README.md` for reproducible commands and the lane handoff for exact verification results and limitations.
