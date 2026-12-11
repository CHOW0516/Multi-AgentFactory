"""Package the generated STruC++ sources for OpenPLC v4's authenticated upload API."""
import argparse
import json
import re
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZIP_DEFLATED, ZipFile

DEMO_MACHINES = (
    ("LATHE-01", "lathe_01", 1500, 200),
    ("LATHE-02", "lathe_02", 1500, 200),
    ("MILL-01", "mill_01", 1800, 250),
    ("MILL-02", "mill_02", 1800, 250),
    ("LASER-01", "laser_01", 3000, 500),
    ("BRAKE-01", "brake_01", 2000, 300),
    ("QC-01", "qc_01", 100, 30),
    ("PACK-01", "pack_01", 50, 10),
)

SIMULATED_MACHINE_PINS = (
    ("start_button", "input", "BOOL"),
    ("fault_input", "input", "BOOL"),
    ("fault_code_in", "input", "UINT"),
    ("power_spike", "input", "BOOL"),
    ("running_ckw", "input", "UINT"),
    ("idle_ckw", "input", "UINT"),
    ("idle_timeout_seconds", "input", "UINT"),
    ("channel_id", "input", "UINT"),
    ("running_out", "output", "BOOL"),
    ("run_word", "output", "UINT"),
    ("fault_word", "output", "UINT"),
    ("heartbeat", "output", "UINT"),
    ("signature_word", "output", "UINT"),
    ("count_hi", "output", "UINT"),
    ("count_lo", "output", "UINT"),
    ("power_ckw", "output", "UINT"),
    ("channel_word", "output", "UINT"),
    ("reset_start", "output", "BOOL"),
    ("reset_fault", "output", "BOOL"),
    ("reset_spike", "output", "BOOL"),
)


def _uid(seed: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"maf:demo-floor:ld:{seed}"))


def _num_id(seed: str) -> str:
    return str(1000000 + (uuid5(NAMESPACE_URL, f"maf:demo-floor:num:{seed}").int % 8999999))


def _bool_var(name: str) -> dict:
    return {
        "name": name,
        "class": "local",
        "type": {"definition": "base-type", "value": "BOOL"},
        "location": "",
        "initialValue": None,
        "documentation": "",
        "debug": False,
    }


def _handle(hid: str, pos: str, htype: str, glb_x: float, glb_y: float, rel_x: float, rel_y: float, style: dict | None = None) -> dict:
    data = {
        "glbPosition": {"x": glb_x, "y": glb_y},
        "relPosition": {"x": rel_x, "y": rel_y},
        "id": hid,
        "position": pos,
        "type": htype,
        "isConnectable": False,
    }
    if style is not None:
        data["style"] = style
    return data


def _rail(rung_id: str, side: str, x: float, height: float, rail_y: float) -> dict:
    nid = f"{side}-rail-{rung_id}"
    is_left = side == "left"
    handle = _handle(
        f"{side}-rail",
        "right" if is_left else "left",
        "source" if is_left else "target",
        x,
        rail_y,
        0,
        rail_y,
        {"top": 20, "right": -3} if is_left else {"top": 20, "left": -3},
    )
    data = {
        "handles": [handle],
        "inputHandles": [] if is_left else [handle],
        "outputHandles": [handle] if is_left else [],
        "numericId": _num_id(nid),
        "variant": side,
        "variable": {"name": ""},
        "executionOrder": 0,
        "draggable": False,
        "selectable": False,
        "deletable": False,
    }
    data["outputConnector" if is_left else "inputConnector"] = handle
    return {
        "id": nid,
        "type": "powerRail",
        "position": {"x": x, "y": 0},
        "data": data,
        "width": 0,
        "height": height,
        "measured": {"width": 0, "height": height},
        "draggable": False,
        "selectable": False,
        "selected": False,
        "dragging": False,
    }


def _contact_or_coil(kind: str, seed: str, var_name: str, x: float, rail_y: float) -> dict:
    prefix = "CONTACT" if kind == "contact" else "COIL"
    nid = f"{prefix}_{_uid(seed)}"
    y = rail_y - 7
    inp = _handle("input", "left", "target", x, rail_y, 0, 7, {"left": -3})
    out = _handle("output", "right", "source", x + 22, rail_y, 22, 7, {"right": -3})
    return {
        "id": nid,
        "type": kind,
        "position": {"x": x, "y": y},
        "data": {
            "handles": [inp, out],
            "variant": "default",
            "inputHandles": [inp],
            "outputHandles": [out],
            "inputConnector": inp,
            "outputConnector": out,
            "numericId": _num_id(seed),
            "variable": _bool_var(var_name),
            "executionOrder": 0,
            "draggable": True,
            "selectable": True,
            "deletable": True,
        },
        "width": 22,
        "height": 14,
        "measured": {"width": 22, "height": 14},
        "draggable": True,
        "selectable": True,
        "selected": False,
        "dragging": False,
    }


def _edge(src: str, dst: str, src_handle: str, dst_handle: str) -> dict:
    return {
        "id": f"e_{src}_{dst}__{src_handle}_{dst_handle}",
        "source": src,
        "target": dst,
        "sourceHandle": src_handle,
        "targetHandle": dst_handle,
    }


def _var_node(seed: str, variant: str, var_name: str, block_id: str, pin_name: str, pin_class: str, pin_type: str, x: float, pin_y: float, width: float) -> dict:
    nid = f"VARIABLE_{_uid(seed)}"
    is_input = variant == "input"
    handle = _handle(
        "output" if is_input else "input",
        "right" if is_input else "left",
        "source" if is_input else "target",
        x + width if is_input else x,
        pin_y,
        width if is_input else 0,
        9,
    )
    data = {
        "handles": [handle],
        "inputHandles": [] if is_input else [handle],
        "outputHandles": [handle] if is_input else [],
        "numericId": _num_id(seed),
        "variable": {"name": var_name},
        "executionOrder": 0,
        "variant": variant,
        "block": {
            "id": block_id,
            "handleId": pin_name,
            "variableType": {
                "name": pin_name,
                "class": pin_class,
                "type": {"definition": "base-type", "value": pin_type},
            },
        },
        "draggable": False,
        "selectable": True,
        "deletable": False,
    }
    data["outputConnector" if is_input else "inputConnector"] = handle
    return {
        "id": nid,
        "type": "variable",
        "position": {"x": x, "y": pin_y - 9},
        "width": width,
        "height": 18,
        "measured": {"width": width, "height": 18},
        "data": data,
        "deletable": False,
        "selectable": True,
        "draggable": False,
        "selected": False,
        "dragging": False,
    }


def _build_demo_floor_ld() -> str:
    var_lines = []
    rungs = []

    for ch, (code, slug, running_ckw, idle_ckw) in enumerate(DEMO_MACHINES):
        base = ch * 8
        var_lines.extend([
            f"    start_{slug} : BOOL;",
            f"    fault_{slug} : BOOL;",
            f"    fault_cmd_{slug} : BOOL;",
            f"    fault_code_{slug} : UINT;",
            f"    power_spike_{slug} : BOOL;",
            f"    spike_cmd_{slug} : BOOL;",
            f"    running_{slug} : BOOL;",
            f"    machine_{ch} : SimulatedMachine;",
            f"    run_{ch} : UINT AT %QW{base};",
            f"    fault_{ch} : UINT AT %QW{base + 1};",
            f"    heartbeat_{ch} : UINT AT %QW{base + 2};",
            f"    signature_{ch} : UINT AT %QW{base + 3};",
            f"    count_hi_{ch} : UINT AT %QW{base + 4};",
            f"    count_lo_{ch} : UINT AT %QW{base + 5};",
            f"    power_{ch} : UINT AT %QW{base + 6};",
            f"    channel_{ch} : UINT AT %QW{base + 7};",
        ])

        # Rung A: Fault / E-Stop contact -> fault_cmd coil
        f_rung_id = f"rung_main_{_uid(f'fault-rung-{ch}')}"
        f_rail_y = 47.0
        f_left = _rail(f_rung_id, "left", 0, 95.2, f_rail_y)
        f_contact = _contact_or_coil("contact", f"fault-contact-{ch}", f"fault_{slug}", 40, f_rail_y)
        f_coil = _contact_or_coil("coil", f"fault-coil-{ch}", f"fault_cmd_{slug}", 190, f_rail_y)
        f_right = _rail(f_rung_id, "right", 280, 95.2, f_rail_y)
        rungs.append({
            "id": f_rung_id,
            "comment": f"{code} (Ch {ch}) Fault / E-Stop — Force True = #1 E-Stop (or set fault_code_{slug} to 1..6); Release Force clears",
            "defaultBounds": [280, 95.2],
            "reactFlowViewport": [280, 115.2],
            "selectedNodes": [],
            "nodes": [f_left, f_contact, f_coil, f_right],
            "edges": [
                _edge(f_left["id"], f_contact["id"], "left-rail", "input"),
                _edge(f_contact["id"], f_coil["id"], "output", "input"),
                _edge(f_coil["id"], f_right["id"], "output", "right-rail"),
            ],
        })

        # Rung B: Power Spike contact -> spike_cmd coil
        s_rung_id = f"rung_main_{_uid(f'spike-rung-{ch}')}"
        s_rail_y = 47.0
        s_left = _rail(s_rung_id, "left", 0, 95.2, s_rail_y)
        s_contact = _contact_or_coil("contact", f"spike-contact-{ch}", f"power_spike_{slug}", 40, s_rail_y)
        s_coil = _contact_or_coil("coil", f"spike-coil-{ch}", f"spike_cmd_{slug}", 190, s_rail_y)
        s_right = _rail(s_rung_id, "right", 280, 95.2, s_rail_y)
        rungs.append({
            "id": s_rung_id,
            "comment": f"{code} (Ch {ch}) Power Spike — Force True = +50% overload power ({running_ckw / 100:.1f}->{running_ckw * 1.5 / 100:.1f} kW); Release Force clears",
            "defaultBounds": [280, 95.2],
            "reactFlowViewport": [280, 115.2],
            "selectedNodes": [],
            "nodes": [s_left, s_contact, s_coil, s_right],
            "edges": [
                _edge(s_left["id"], s_contact["id"], "left-rail", "input"),
                _edge(s_contact["id"], s_coil["id"], "output", "input"),
                _edge(s_coil["id"], s_right["id"], "output", "right-rail"),
            ],
        })

        # Rung C: Start contact -> SimulatedMachine FB -> running coil + %QW outputs + auto-reset on Release Force
        m_rung_id = f"rung_main_{_uid(f'machine-rung-{ch}')}"
        block_x, block_y, block_w, pin_step = 260.0, 20.0, 150.0, 24.0
        rail_y = block_y + 28.0  # 48.0
        rung_h, rung_w = 370.0, 640.0
        block_h = 28.0 + 11 * pin_step + 24.0

        m_left = _rail(m_rung_id, "left", 0, rung_h, rail_y)
        m_contact = _contact_or_coil("contact", f"start-contact-{ch}", f"start_{slug}", 40, rail_y)
        m_coil = _contact_or_coil("coil", f"run-coil-{ch}", f"running_{slug}", 560, rail_y)
        m_right = _rail(m_rung_id, "right", rung_w, rung_h, rail_y)

        block_id = f"BLOCK_{_uid(f'block-{ch}')}"
        input_pins = [(n, c, t) for n, c, t in SIMULATED_MACHINE_PINS if c == "input"]
        output_pins = [(n, c, t) for n, c, t in SIMULATED_MACHINE_PINS if c == "output"]
        in_handles = [
            _handle(n, "left", "target", block_x, rail_y + idx * pin_step, 0, 28 + idx * pin_step, {"top": 36 + idx * pin_step, "left": 0})
            for idx, (n, _, _) in enumerate(input_pins)
        ]
        out_handles = [
            _handle(n, "right", "source", block_x + block_w, rail_y + idx * pin_step, block_w, 28 + idx * pin_step, {"top": 36 + idx * pin_step, "right": 0})
            for idx, (n, _, _) in enumerate(output_pins)
        ]

        input_bindings = [
            ("fault_input", "BOOL", f"fault_cmd_{slug}", 1),
            ("fault_code_in", "UINT", f"fault_code_{slug}", 2),
            ("power_spike", "BOOL", f"spike_cmd_{slug}", 3),
            ("running_ckw", "UINT", str(running_ckw), 4),
            ("idle_ckw", "UINT", str(idle_ckw), 5),
            ("idle_timeout_seconds", "UINT", "120", 6),
            ("channel_id", "UINT", str(ch), 7),
        ]
        output_bindings = [
            ("run_word", "UINT", f"run_{ch}", 1),
            ("fault_word", "UINT", f"fault_{ch}", 2),
            ("heartbeat", "UINT", f"heartbeat_{ch}", 3),
            ("signature_word", "UINT", f"signature_{ch}", 4),
            ("count_hi", "UINT", f"count_hi_{ch}", 5),
            ("count_lo", "UINT", f"count_lo_{ch}", 6),
            ("power_ckw", "UINT", f"power_{ch}", 7),
            ("channel_word", "UINT", f"channel_{ch}", 8),
            ("reset_start", "BOOL", f"start_{slug}", 9),
            ("reset_fault", "BOOL", f"fault_{slug}", 10),
            ("reset_spike", "BOOL", f"power_spike_{slug}", 11),
        ]

        connected_vars = [
            {"handleId": pin, "type": "input", "variable": {"name": val}}
            for pin, _, val, _ in input_bindings
        ] + [
            {"handleId": pin, "type": "output", "variable": {"name": val}}
            for pin, _, val, _ in output_bindings
        ]

        block_node = {
            "id": block_id,
            "type": "block",
            "position": {"x": block_x, "y": block_y},
            "data": {
                "handles": in_handles + out_handles,
                "inputHandles": in_handles,
                "outputHandles": out_handles,
                "inputConnector": in_handles[0],
                "outputConnector": out_handles[0],
                "numericId": _num_id(f"block-{ch}"),
                "variant": {
                    "name": "SimulatedMachine",
                    "type": "function-block",
                    "variables": [
                        {"name": n, "class": c, "type": {"definition": "base-type", "value": t}}
                        for n, c, t in SIMULATED_MACHINE_PINS
                    ],
                    "documentation": "Protocol v2 (19784): Force True on start = +1 stroke (Running 120s), live power (0.01 kW), structured fault codes 1..6.",
                    "extensible": False,
                },
                "variable": {
                    "name": f"machine_{ch}",
                    "class": "local",
                    "type": {"definition": "derived", "value": "SimulatedMachine"},
                    "location": "",
                    "initialValue": None,
                    "documentation": "",
                    "debug": False,
                },
                "executionOrder": 0,
                "executionControl": False,
                "lockExecutionControl": False,
                "connectedVariables": connected_vars,
                "draggable": True,
                "selectable": True,
                "deletable": True,
            },
            "width": block_w,
            "height": block_h,
            "measured": {"width": block_w, "height": block_h},
            "draggable": True,
            "selectable": True,
            "selected": False,
            "dragging": False,
        }

        nodes = [m_left, m_contact, block_node, m_coil, m_right]
        edges = [
            _edge(m_left["id"], m_contact["id"], "left-rail", "input"),
            _edge(m_contact["id"], block_id, "output", "start_button"),
            _edge(block_id, m_coil["id"], "running_out", "input"),
            _edge(m_coil["id"], m_right["id"], "output", "right-rail"),
        ]

        for pin, ptype, val, idx in input_bindings:
            vnode = _var_node(f"in-{ch}-{pin}", "input", val, block_id, pin, "input", ptype, 105.0, rail_y + idx * pin_step, 130.0)
            nodes.append(vnode)
            edges.append(_edge(vnode["id"], block_id, "output", pin))

        for pin, ptype, val, idx in output_bindings:
            vnode = _var_node(f"out-{ch}-{pin}", "output", val, block_id, pin, "output", ptype, 430.0, rail_y + idx * pin_step, 115.0)
            nodes.append(vnode)
            edges.append(_edge(block_id, vnode["id"], pin, "input"))

        rungs.append({
            "id": m_rung_id,
            "comment": f"{code} (Ch {ch}) Stroke — Force True on start_{slug} = +1 part (Running 2 min, {running_ckw / 100:.1f} kW); Release Force snaps back (+0)",
            "defaultBounds": [rung_w, rung_h],
            "reactFlowViewport": [rung_w, rung_h + 20],
            "selectedNodes": [],
            "nodes": nodes,
            "edges": edges,
        })

    body = json.dumps({"name": "main", "rungs": rungs}, indent=2)
    header = "PROGRAM main\n  VAR\n" + "\n".join(var_lines) + "\n  END_VAR\n  VAR_OUTPUT\n  END_VAR\n\n"
    return header + body + "\nEND_PROGRAM\n"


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
        archive.writestr("pous/function-blocks/SimulatedMachine.st", machine + "\n")
        archive.writestr("pous/programs/main.ld", _build_demo_floor_ld())
    print(f"Created {editor_archive}")
