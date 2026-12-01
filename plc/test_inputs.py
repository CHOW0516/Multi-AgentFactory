"""Test-only local inputs: presence of /var/run/runtime/fault-N sets %IX0.N.

This is NOT part of the adapter. No network or Modbus writes are used for injection.
"""

import sys
from threading import Event, Thread
from pathlib import Path

sys.path.insert(0, "/workdir/core/src/drivers/plugins/python")
from shared import SafeBufferAccess, safe_extract_runtime_args_from_capsule
from shared.image_sizes import set_image_sizes  # noqa: F401

access = None
stop = Event()
worker = None


def init(capsule):
    global access
    args, error = safe_extract_runtime_args_from_capsule(capsule)
    if args is None:
        raise RuntimeError(error)
    access = SafeBufferAccess(args)
    return access.is_valid


def update_inputs():
    for bit in range(2):
        ok, error = access.write_bool_input(0, bit, Path(f"/var/run/runtime/fault-{bit}").exists(), thread_safe=True)
        if not ok:
            raise RuntimeError(error)


def start_loop():
    global worker
    stop.clear()
    def run():
        while not stop.is_set():
            update_inputs()
            stop.wait(0.1)
    worker = Thread(target=run, daemon=True)
    worker.start()
    return True


def stop_loop():
    stop.set()
    if worker is not None:
        worker.join(timeout=2)
    return worker is None or not worker.is_alive()


def cleanup():
    stop_loop()
