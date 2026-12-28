import asyncio
import logging
import os
from datetime import UTC, datetime
from functools import partial
from time import monotonic

from app.agents.monitoring.watchdog import scan_silent_delays
from app.core.logging import setup_logging
from app.messaging import RESULT_ROUTING_KEY, RESULTS_QUEUE, get_broker, run_consumer

from . import action_reminders, attention, huddles, machine_replans, stock_watch, stuck_orders, workflow
from .outbox import drain_events
from .quick_check import OnlyAfterChange, QuickCheck, Work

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


async def attempt(operation, *arguments):
    try:
        await operation(*arguments)
        return True
    except Exception:
        logger.exception("Worker poll failed in %s", operation.__name__)
        return False


async def fast_round(check):
    now = datetime.now(UTC)
    try:
        work = await check.look(now)
    except Exception:
        logger.exception("Quick check failed; reading every active order")
        work = Work(None)
    orders = work.order_ids is None or bool(work.order_ids)
    if orders and await attempt(workflow.tick, now, work.order_ids):
        check.finished()
    if work.replans:
        await attempt(machine_replans.advance)
    if work.huddles:
        await attempt(huddles.advance)
    if orders or work.replans or work.huddles or work.events:
        await attempt(drain_events)


async def poll():
    from app.api.guide import STUCK_AFTER

    embedded = os.getenv("EMBED_WORKERS", "").strip().lower() in {"1", "true", "yes"}
    fast_interval = 3.0 if embedded else 1.0
    slow_interval = 30.0
    next_slow = 0.0
    slow_operations = (
        action_reminders.advance, attention.send_morning_briefing, scan_silent_delays,
        OnlyAfterChange(partial(stuck_orders.advance, force=True), name="stuck_orders",
                        at_most_every=stuck_orders.CHECK_EVERY_SECONDS, waiting_for=STUCK_AFTER),
        OnlyAfterChange(stock_watch.advance, name="stock_watch"),
    )
    check = QuickCheck()
    while True:
        await fast_round(check)
        now = monotonic()
        if now >= next_slow:
            next_slow = now + slow_interval
            for operation in slow_operations:
                await attempt(operation)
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
