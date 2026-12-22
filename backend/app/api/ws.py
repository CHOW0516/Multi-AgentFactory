import asyncio
import json
import logging
import uuid
from collections.abc import Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime

import jwt
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.api.action_proposals import KIND_CAPABILITY
from app.core.db import session_scope
from app.core.permissions import DEFAULT_GRANTS, capabilities_for
from app.core.security import decode_access_token, token_matches_password
from app.messaging import InMemoryBroker, get_broker
from app.models import User
from app.schemas.contracts import UI_ONLY_EVENTS

logger = logging.getLogger(__name__)
# Connected local WebSocket queues for zero-hop delivery of ephemeral frames in single-process deployments.
_LOCAL_LISTENERS: set[Callable[[str, bytes], None]] = set()


def broadcast_local(routing_key: str, body: bytes) -> int:
    """Deliver a frame directly to all connected local WebSocket clients without a broker round-trip."""
    listeners = list(_LOCAL_LISTENERS)
    for deliver in listeners:
        try:
            deliver(routing_key, body)
        except Exception:
            logger.debug("Skipped local WS delivery for %s", routing_key, exc_info=True)
    return len(listeners)


@asynccontextmanager
async def expose_desktop_url(app):
    # Foundation discovers routers under /api. The desktop also has a contracted root URL.
    if not any(getattr(route, "path", None) == "/ws" for route in app.routes):
        app.add_api_websocket_route("/ws", websocket)
    yield


router = APIRouter(tags=["live events"], lifespan=expose_desktop_url)
EVENT_TYPES = {
    f"event.{event}": event.replace(".", "_")
    for event in (
        "agent_message",
        "order.state_changed",
        "approval.created",
        "machine.status_changed",
        "notification",
        "factory_action.applied",
        "chat.thread_changed",
        "chat.proposal_changed",
        "chat.progress",
        "permissions.changed",
    )
}
PUBLIC_MESSAGE_FIELDS = {
    "message_id",
    "correlation_id",
    "order_id",
    "type",
    "message_type",
    "from_agent",
    "to_agent",
    "action",
    "status",
    "latency_ms",
    "tokens_in",
    "tokens_out",
    "sent_at",
    "attempt",
    "in_reply_to",
    "reply_by",
}


def project_event(routing_key, envelope, user_id, role, capabilities=None):
    """`capabilities` is the viewer's current grant set; None means the department defaults."""
    if capabilities is None:
        capabilities = frozenset(DEFAULT_GRANTS.get(role, ()))

    def allows(*names):
        return role == "admin" or bool(capabilities & set(names))

    if routing_key not in EVENT_TYPES:
        return None
    data = envelope if routing_key == "event.agent_message" else envelope.get("payload", {})
    if routing_key == "event.agent_message" and data.get("action") == "event.notification":
        notification = data.get("payload", {})
        if str(user_id) not in {str(identifier) for identifier in notification.get("user_ids", [])}:
            return None
        data = {**data, "payload": {**notification, "user_ids": [str(user_id)]}}
    if routing_key == "event.agent_message":
        # Agent-message copies of UI events reach the right people through their own events.
        action = data.get("action")
        if action in UI_ONLY_EVENTS:
            return None
        if action == "event.approval.created" and not allows("approvals.view", "approvals.decide"):
            return None
    elif routing_key in ("event.order.state_changed", "event.machine.status_changed", "event.factory_action.applied"):
        if not allows("floor.view", "orders.view", "materials.view", "schedule.view"):
            return None
    if routing_key == "event.chat.thread_changed":
        owner = data.get("owner_id")
        if owner is None:
            if not (allows("assistant.actions") and allows("orders.view")):
                return None
        elif str(owner) != str(user_id) or data.get("owner_role") != role:
            return None
        data = {"thread_id": data["thread_id"], **({"deleted": True} if data.get("deleted") else {})}
    elif routing_key == "event.chat.progress":
        owner = data.get("owner_id")
        if owner is None:
            if not (allows("assistant.actions") and allows("orders.view")):
                return None
        elif str(owner) != str(user_id) or data.get("owner_role") != role:
            return None
        data = {k: v for k, v in data.items() if k not in ("owner_id", "owner_role")}
    elif routing_key == "event.chat.proposal_changed":
        kind = data.get("kind")
        if kind is None:
            return None
        if kind == "send_email":
            if not (allows("email.send") and allows("email.view")):
                return None
        elif kind == "reuse_design":
            if not allows("assistant.actions") or not any(
                allows(cap) for cap in ("orders.review", "approvals.decide", "master_data.manage")
            ):
                return None
        elif not allows("assistant.actions") or (kind in KIND_CAPABILITY and not allows(KIND_CAPABILITY[kind])):
            return None
    elif routing_key == "event.notification":
        if str(user_id) not in {str(identifier) for identifier in data.get("user_ids", [])}:
            return None
        data = {**data, "user_ids": [str(user_id)]}
    elif routing_key == "event.agent_message" and not (allows("agent_map.view") and allows("prices.view")):
        # The floor animates from public fields; payloads, notes and costs need the agent map and prices.
        template = data.get("public_message_template")
        data = {key: value for key, value in data.items() if key in PUBLIC_MESSAGE_FIELDS}
        data |= {"payload": {}, "notes": None, "cost_usd": 0}
        if template:
            data["message_template"] = template
    elif routing_key == "event.approval.created" and not allows("approvals.view", "approvals.decide"):
        return None
    if routing_key == "event.agent_message":
        data = {key: value for key, value in data.items() if key != "public_message_template"}
    return {
        "type": EVENT_TYPES[routing_key],
        "data": data,
        "at": envelope.get("sent_at") or datetime.now(UTC).isoformat(),
    }


@asynccontextmanager
async def subscribe():
    broker = get_broker()
    frames = asyncio.Queue(maxsize=256)
    queue_name = f"p3.live.{uuid.uuid4()}"
    dropped = 0

    def deliver(key, body):
        nonlocal dropped
        if frames.full():
            frames.get_nowait()
            dropped += 1
            if dropped == 1 or dropped % 256 == 0:
                logger.warning("Live event queue %s overflow: %d frames dropped", queue_name, dropped)
        frames.put_nowait((key, body))

    _LOCAL_LISTENERS.add(deliver)
    try:
        if isinstance(broker, InMemoryBroker):

            async def on_delivery(message):
                deliver(message.routing_key, message.body)
                return True

            entry = (queue_name, list(EVENT_TYPES), on_delivery)
            broker.consumers.append(entry)
            try:
                yield frames
            finally:
                broker.consumers.remove(entry)
            return

        await broker.connect()
        async with broker.connection.channel() as channel:
            queue = await channel.declare_queue(queue_name, exclusive=True, auto_delete=True)
            for key in EVENT_TYPES:
                await queue.bind("factory", routing_key=key)

            async def on_message(message):
                deliver(message.routing_key, message.body)

            await queue.consume(on_message, no_ack=True)
            yield frames
    finally:
        _LOCAL_LISTENERS.discard(deliver)


@router.websocket("/ws")
async def websocket(socket: WebSocket, token: str = ""):
    # Only echo the protocol name. Older clients still supply the query parameter.
    protocols = socket.scope.get("subprotocols", [])
    protocol = "factory-v1" if "factory-v1" in protocols else None
    if protocol:
        token = next((p.removeprefix("bearer.") for p in protocols if p.startswith("bearer.")), "")
    try:
        claims = decode_access_token(token)
        user_id = uuid.UUID(claims["sub"])
    except (ValueError, TypeError, KeyError, jwt.PyJWTError):
        await socket.close(code=1008)
        return
    async with session_scope() as session:
        user = await session.get(User, user_id)
        if not user or not user.is_active or not token_matches_password(claims, user):
            await socket.close(code=1008)
            return
        role = user.role
        capabilities = await capabilities_for(session, user)

    async def refresh():
        """Re-read the account so permission or role changes apply to an open socket."""
        async with session_scope() as session:
            current = await session.get(User, user_id)
            if not current or not current.is_active or not token_matches_password(claims, current):
                return None
            return current.role, await capabilities_for(session, current)

    try:
        async with subscribe() as frames:
            await socket.accept(subprotocol=protocol)
            reader = asyncio.create_task(socket.receive())
            frame = asyncio.create_task(frames.get())
            try:
                loop = asyncio.get_running_loop()
                heartbeat_at = loop.time() + 20
                while True:
                    if datetime.now(UTC).timestamp() >= claims["exp"]:
                        await socket.close(code=1008)
                        break
                    done, _ = await asyncio.wait(
                        (reader, frame),
                        timeout=max(0, heartbeat_at - loop.time()),
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if reader in done:
                        if reader.result()["type"] == "websocket.disconnect":
                            break
                        reader = asyncio.create_task(socket.receive())
                    if frame in done:
                        key, body = frame.result()
                        try:
                            if key == "event.permissions.changed":
                                state = await refresh()
                                if state is None:
                                    await socket.close(code=1008)
                                    break
                                role, capabilities = state
                            event = project_event(key, json.loads(body), user_id, role, capabilities)
                        except (ValueError, AttributeError, TypeError):
                            event = None
                        if event:
                            await socket.send_json(event)
                        frame = asyncio.create_task(frames.get())
                    if loop.time() >= heartbeat_at:
                        state = await refresh()
                        if state is None:
                            await socket.close(code=1008)
                            break
                        role, capabilities = state
                        await socket.send_json(
                            {"type": "heartbeat", "data": {}, "at": datetime.now(UTC).isoformat()}
                        )
                        heartbeat_at = loop.time() + 20
            finally:
                reader.cancel()
                frame.cancel()
                await asyncio.gather(reader, frame, return_exceptions=True)
    except WebSocketDisconnect:
        pass
