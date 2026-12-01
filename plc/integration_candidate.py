"""Candidate shared-owner changes, applied ONLY inside a disposable validation image.

No worktree files outside this lane are changed. Claude must review/integrate these changes.
Exact replacements fail closed if the shared sources have changed.
"""

from pathlib import Path


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Shared integration request no longer applies: {old[:80]!r}")
    return text.replace(old, new)


def candidate(name, source):
    if name.endswith('envelope.py'):
        return replace(source, '    "simulator",', '    "simulator",\n    "plc",')
    if name.endswith('api.py'):
        return replace(source, 'class FloorMachine(ApiModel):', '''class MachineTelemetry(ApiModel):
    source: Literal["simulator", "plc", "manual"]
    state: Literal["live", "stale", "disconnected", "none"]
    last_ok_at: datetime | None


class FloorMachine(ApiModel):
    telemetry: MachineTelemetry | None = None''')
    if name.endswith('outbox.py'):
        source = replace(source, 'from datetime import UTC, datetime', 'import uuid\nfrom datetime import UTC, datetime')
        source = replace(source, 'actor: str = "orchestrator") -> None:', 'actor: str = "orchestrator", *, message_id: uuid.UUID | None = None) -> None:')
        source = replace(source, '        AuditLog(\n            agent=actor,', '        AuditLog(\n            id=message_id or uuid.uuid4(),\n            agent=actor,')
        return replace(source, 'await publish_event(event.action, event.after, from_agent=event.agent)', 'await publish_event(event.action, event.after, from_agent=event.agent, message_id=event.id)')
    source = replace(source, 'order_id: uuid.UUID | None = None\n) -> Envelope:', 'order_id: uuid.UUID | None = None, *, message_id: uuid.UUID | None = None\n) -> Envelope:')
    source = replace(source, 'type="event", from_agent=from_agent, action=routing_key, payload=clean_data, order_id=order_id', 'message_id=message_id or uuid.uuid4(), type="event", from_agent=from_agent, action=routing_key, payload=clean_data, order_id=order_id')
    source = replace(source, '        session.add(\n            AgentMessage(', '        await session.execute(\n            insert(AgentMessage).values(')
    return replace(source, '                sent_at=envelope.sent_at,\n            )\n        )', '                sent_at=envelope.sent_at,\n            ).on_conflict_do_nothing(index_elements=["message_id"])\n        )')


if __name__ == '__main__':
    import sys
    import os
    root = Path(sys.argv[1])
    if root != Path("/app") or os.environ.get("PLC_CANDIDATE_BUILD") != "1" or os.path.ismount(root):
        raise SystemExit("Only apply inside an unmounted /app in a disposable validation image")
    for name in ['app/schemas/envelope.py', 'app/schemas/api.py', 'app/orchestrator/outbox.py', 'app/messaging/core.py']:
        path = root / name
        original = path.read_text()
        updated = candidate(name, original)
        path.write_text(updated)
        print('Candidate shared-owner request applied:', name)
