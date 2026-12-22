"""Run orchestrator and all 5 specialist agents in one process.

EMBED_WORKERS=true runs them inside the FastAPI process (single-container free tiers like Render 512 MB RAM).
`python -m app.cloud_workers` runs them in one worker process beside the API (the compose service "workers").
Local docker-compose leaves EMBED_WORKERS unset and by default runs each worker in its own container.
"""

import asyncio
import logging

from app.core.logging import setup_logging
from app.messaging import RESULT_ROUTING_KEY, RESULTS_QUEUE, get_broker, run_consumer

logger = logging.getLogger(__name__)


async def _supervised(name: str, coro_factory) -> None:
    """Keep a background worker alive if an unexpected transient error occurs."""
    while True:
        try:
            await coro_factory()
            return
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Embedded worker %s crashed; restarting in 5s", name)
            await asyncio.sleep(5)


async def start_embedded_workers() -> list[asyncio.Task]:
    from app.agents.maintenance.__main__ import main as maintenance_main
    from app.agents.material.__main__ import expire_periodically
    from app.agents.material.__main__ import handle as material_handle
    from app.agents.monitoring import handle as monitoring_handle
    from app.agents.order.__main__ import handle as order_handle
    from app.agents.order.mail import poll_periodically
    from app.agents.planning.__main__ import handle as planning_handle
    from app.orchestrator.__main__ import EVENTS as ORCHESTRATOR_EVENTS
    from app.orchestrator.__main__ import handle as orchestrator_handle
    from app.orchestrator.__main__ import poll as orchestrator_poll

    # Connect once before spawning consumers so they share one robust connection cleanly.
    await get_broker().connect()
    logger.info("Starting orchestrator and 5 specialist agents in-process")

    specs = [
        (
            "orchestrator.consumer",
            lambda: run_consumer(
                RESULTS_QUEUE, orchestrator_handle, [RESULT_ROUTING_KEY, *ORCHESTRATOR_EVENTS], prefetch=1
            ),
        ),
        ("orchestrator.poll", orchestrator_poll),
        ("agent.order.consumer", lambda: run_consumer("agent.order", order_handle)),
        ("agent.order.mail", poll_periodically),
        ("agent.material.consumer", lambda: run_consumer("agent.material", material_handle)),
        ("agent.material.expire", expire_periodically),
        ("agent.planning.consumer", lambda: run_consumer("agent.planning", planning_handle, prefetch=1)),
        (
            "agent.monitoring.consumer",
            lambda: run_consumer("agent.monitoring", monitoring_handle, ["event.machine.raw"], prefetch=1),
        ),
        ("agent.maintenance", maintenance_main),
    ]
    return [asyncio.create_task(_supervised(name, factory), name=name) for name, factory in specs]


async def main() -> None:
    setup_logging()
    try:
        await asyncio.gather(*await start_embedded_workers())
    finally:
        await get_broker().close()


if __name__ == "__main__":
    asyncio.run(main())
