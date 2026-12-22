"""Read-only smoke test for the public Render service. No user credentials required."""

import argparse
import json
import re
import time
from urllib.request import Request, urlopen


def probe(base, path):
    start = time.monotonic()
    with urlopen(Request(base + path, headers={"Cache-Control": "no-cache"}), timeout=90) as response:
        if response.status != 200 or response.url != base + path:
            raise RuntimeError(f"Unexpected response for {path}")
        print(f"{path} {response.status} {time.monotonic() - start:.2f}s")
        return json.load(response), response.headers.get("X-App-Revision")


def check(base, revision):
    health, actual = probe(base, "/api/health")
    if actual != revision[:12] or health.get("database") is not True or health.get("status") != "ok":
        raise RuntimeError(f"Expected healthy revision {revision[:12]}, received {actual}")
    ready, _ = probe(base, "/api/ready")
    if ready.get("status") != "ready" or not all(ready.get(k) is True for k in ("consumers", "events_current")):
        raise RuntimeError("Worker or event backlog check failed")
    version, _ = probe(base, "/app/version.json")
    if not version.get("build"):
        raise RuntimeError("Missing hosted app build")
    print(f"Verified {actual}, mode={health.get('app_mode')}, hosted build={version['build']}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision", help="Expected Git SHA, at least 12 characters")
    parser.add_argument("--base", default="https://multi-agentfactory.onrender.com")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{12,40}", args.revision):
        parser.error("Use a lowercase hexadecimal commit ID")
    check(args.base.rstrip("/"), args.revision)
