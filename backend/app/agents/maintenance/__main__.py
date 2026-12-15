import asyncio
import logging
import os

from app.core.logging import setup_logging

from . import scan


async def main():
    setup_logging()
    interval = 20 if os.getenv("EMBED_WORKERS", "").strip().lower() in {"1", "true", "yes"} else 5
    while True:
        try:
            await scan()
        except Exception:
            logging.exception("Could not scan maintenance events")
        await asyncio.sleep(interval)


if __name__ == "__main__":
    asyncio.run(main())
