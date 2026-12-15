import asyncio
import logging
import os
from time import monotonic

from app.agents.monitoring.watchdog import scan_silent_delays
from app.core.logging import setup_logging
from app.messaging import RESULT_ROUTING_KEY, RESULTS_QUEUE, get_broker, run_consumer

from . import action_reminders, attention, huddles, machine_replans, stuck_orders, workflow
from .outbox import drain_events

EVENTS = [
    "event.order.received",
    "event.order.fields_corrected",
    "event.order.revised",
    "event.machine.unavailable",
    "event.order.behind_schedule",
]
logger = logging.getLogger(__name__)


async def handle(message):
    if message.type == "event" and message.action == "event.machine.unavailable":
        await machine_replans.enqueue(message)
    elif message.type == "result" and message.action == "huddle_view":
        await huddles.record_view(message)
    elif message.type == "result" and message.order_id is None:
        await machine_replans.finish(message)
    else:
        await workflow.handle_order_message(message)


async def poll():
    embedded = os.getenv("EMBED_WORKERS", "").strip().lower() in {"1", "true", "yes"}
    fast_interval = 3.0 if embedded else 1.0
    slow_interval = 30.0
    next_slow = 0.0
    fast_ops = (workflow.tick, machine_replans.advance, huddles.advance, drain_events)
    slow_ops = (action_reminders.advance, attention.send_morning_briefing, stuck_orders.advance, scan_silent_delays)
    while True:
        ops = fast_ops
        now = monotonic()
        if now >= next_slow:
            ops = fast_ops + slow_ops
            next_slow = now + slow_interval
        for operation in ops:
            try:
                await operation()
            except Exception:
                logger.exception("Worker poll failed in %s", operation.__name__)
        await asyncio.sleep(fast_interval)


async def main():
    setup_logging()
    broker = get_broker()
    try:
        await broker.connect()
        await asyncio.gather(
            run_consumer(RESULTS_QUEUE, handle, [RESULT_ROUTING_KEY, *EVENTS], prefetch=1), poll()
        )
    finally:
        await broker.close()


if __name__ == "__main__":
    asyncio.run(main())
