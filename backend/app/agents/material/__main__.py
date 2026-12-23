import asyncio
import logging

from app.agents.huddle import give_view, order_numbers
from app.agents.material import service
from app.core.db import session_scope
from app.core.logging import setup_logging
from app.messaging import publish_result, run_consumer
from app.schemas.contracts import Empty, HuddleViewPayload, HuddleViewResult, OrderRef
from app.schemas.envelope import Envelope

logger = logging.getLogger(__name__)

ACTIONS = {
    "recheck_holds": service.recheck_holds,
    "confirm_holds": service.confirm_holds,
    "release_holds": service.release_holds,
    "create_purchase_requests": service.create_purchase_requests,
}


async def handle(task: Envelope) -> None:
    if task.action == "huddle_view":
        await publish_result(task, "ok", await huddle_view(task))
        return
    order_id = OrderRef.model_validate(task.payload).order_id
    async with session_scope() as session:
        if task.action == "check_and_hold":
            result = await service.check_and_hold(session, order_id, task.message_id)
        else:
            result = await ACTIONS[task.action](session, order_id)
    await publish_result(task, "ok", result if result is not None else Empty())


async def huddle_view(task: Envelope) -> HuddleViewResult:
    payload = HuddleViewPayload.model_validate(task.payload)
    async with session_scope() as session:
        facts = await service.huddle_facts(session, payload.order_ids)
        numbers = await order_numbers(session, payload.order_ids)
    return HuddleViewResult(facts=facts, view=await give_view("material", payload.reason, facts, numbers))


async def expire_periodically() -> None:
    while True:
        try:
            async with session_scope() as session:
                await service.expire_holds(session)
        except Exception:
            logger.exception("Could not expire temporary stock holds")
        try:
            async with session_scope() as session:
                await service.reorder_low_stock(session)
        except Exception:
            logger.exception("Could not check for low stock")
        await asyncio.sleep(60)


async def main() -> None:
    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(run_consumer("agent.material", handle))
        tasks.create_task(expire_periodically())


if __name__ == "__main__":
    setup_logging()
    asyncio.run(main())
