"""FastAPI app. Every module in app/api/ that defines `router` is included automatically under /api."""

import asyncio
import importlib
import logging
import os
import pkgutil
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

import app.api as api_package
from app.core.bad_input import add_bad_input_handlers
from app.core.config import settings
from app.core.http_guard import HttpGuard
from app.core.logging import setup_logging
from app.messaging import get_broker

logger = logging.getLogger(__name__)


def discover_routers() -> list[tuple[str, APIRouter]]:
    routers = []
    for module_info in sorted(pkgutil.iter_modules(api_package.__path__), key=lambda info: info.name):
        if module_info.name.startswith("_"):
            continue
        module = importlib.import_module(f"{api_package.__name__}.{module_info.name}")
        router = getattr(module, "router", None)
        if isinstance(router, APIRouter):
            routers.append((module_info.name, router))
    return routers


@asynccontextmanager
async def lifespan(application: FastAPI):
    from app.api.chat import chat_worker
    from app.llm.client import close_http_client

    setup_logging()
    embed = os.getenv("EMBED_WORKERS", "").strip().lower() in {"1", "true", "yes"}
    worker_count = 1 if embed else 2
    workers = [asyncio.create_task(chat_worker(application)) for _ in range(worker_count)]
    if embed:
        from app.cloud_workers import start_embedded_workers

        workers.extend(await start_embedded_workers())
    elif settings.gmail_poll_in_api and settings.mail_source == "gmail":
        from app.agents.order.mail import poll_periodically

        workers.append(asyncio.create_task(poll_periodically(), name="gmail.poll"))
        logger.info("Gmail polling started in the API process")
    try:
        yield
    finally:
        for worker in workers:
            worker.cancel()
        await asyncio.gather(*workers, return_exceptions=True)
        await close_http_client()
        await get_broker().close()


def create_app() -> FastAPI:
    # The API description helps an attacker more than a user, so only the demo serves it.
    docs = {} if settings.app_mode == "demo" else {"openapi_url": None, "docs_url": None, "redoc_url": None}
    application = FastAPI(title=settings.app_name, lifespan=lifespan, **docs)
    add_bad_input_handlers(application)
    application.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)
    application.add_middleware(HttpGuard)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    for module_name, router in discover_routers():
        application.include_router(router, prefix="/api")
        logger.debug("Included router from app.api.%s", module_name)
    desktop_ui_dir = Path(settings.desktop_ui_dir)
    if (desktop_ui_dir / "index.html").is_file():
        application.mount("/app", DesktopUiFiles(directory=desktop_ui_dir, html=True), name="desktop-ui")
        logger.info("Serving desktop screens from %s at /app/", desktop_ui_dir)
    return application


class DesktopUiFiles(StaticFiles):
    """Built desktop screens. index.html and version.json are never cached, so a new deploy shows at once.
    Files in assets/ have content hashes in their names, so they are kept and never asked for again."""

    def file_response(self, full_path, stat_result, scope, status_code=200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        path = Path(full_path)
        if path.name in {"index.html", "version.json"}:
            response.headers["Cache-Control"] = "no-cache"
        elif path.parent.name == "assets":
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


app = create_app()
