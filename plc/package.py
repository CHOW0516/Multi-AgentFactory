"""Package the generated STruC++ sources for OpenPLC v4's authenticated upload API."""
import argparse
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--demo-floor", action="store_true")
args = parser.parse_args()
root = Path(__file__).resolve().parent
if args.demo_floor:
    root /= "demo-floor"
generated = root / "generated"
files = ["generated.cpp", "generated.hpp", "generated_debug.cpp", "defines.h", "conf/modbus_slave.json"]
if not args.demo_floor:
    files.append("conf/test_inputs.json")
files.extend(str(path.relative_to(generated)) for path in (generated / "strucpp_runtime").rglob("*") if path.is_file())
for name in files:
    if not (generated / name).is_file():
        raise SystemExit(f"Missing compiled file {name}. Run plc/build.mjs first.")
with ZipFile(root / "program.zip", "w", compression=ZIP_DEFLATED) as archive:
    for name in sorted(files):
        archive.write(generated / name, name)
print(f"Created {root / 'program.zip'}")

if args.demo_floor:
    source = (root / "machines.st").read_text(encoding="utf-8")
    modbus = json.loads((generated / "conf/modbus_slave.json").read_text(encoding="utf-8"))
    listener = modbus["network_configuration"]
    interval, priority = re.search(r"TASK \w+\(INTERVAL := (\S+), PRIORITY := (\d+)\);", source).groups()
    project_files = {
        "project.json": {
            "meta": {"name": "Eight Machine Demo", "type": "plc-project"},
            "data": {
                "dataTypes": [], "globalVariableLists": [], "pous": [], "libraries": [],
                "configuration": {"resource": {
                    "tasks": [{"name": "tick", "triggering": "Cyclic", "interval": interval, "priority": int(priority)}],
                    "instances": [{"name": "demo_floor", "task": "tick", "program": "main"}],
                    "globalVariables": [],
                }},
            },
        },
        "devices/configuration.json": {
            "deviceBoard": "OpenPLC Runtime v4", "communicationPort": "",
            "runtimeIpAddress": "127.0.0.1", "vendorScreenData": {},
        },
        "devices/pin-mapping.json": {},
        "devices/servers/factory.json": {
            "name": "factory", "protocol": "modbus-tcp",
            "modbusSlaveConfig": {
                "enabled": True, "transports": ["tcp"],
                "networkInterface": listener["host"], "port": listener["port"],
                "bufferMapping": {"holdingRegisters": {"qwCount": modbus["buffer_mapping"]["holding_registers"]["qw_count"]}},
            },
        },
    }
    editor_archive = generated / "editor-project.zip"
    with ZipFile(editor_archive, "w", compression=ZIP_DEFLATED) as archive:
        for name, data in project_files.items():
            archive.writestr(name, json.dumps(data, indent=2) + "\n")
        machine = re.search(r"FUNCTION_BLOCK SimulatedMachine\b.*?END_FUNCTION_BLOCK", source, re.DOTALL).group()
        main = re.search(r"PROGRAM Main\b.*?END_PROGRAM", source, re.DOTALL).group()
        archive.writestr("pous/function-blocks/SimulatedMachine.st", machine + "\n")
        archive.writestr("pous/programs/main.st", main.replace("PROGRAM Main", "PROGRAM main", 1) + "\n")
    print(f"Created {editor_archive}")
