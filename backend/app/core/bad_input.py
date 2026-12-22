"""Answer 422, not 500, when a value passes the schema but cannot be stored or calculated with."""

import logging

from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError

logger = logging.getLogger(__name__)
DETAIL = "A value is too long, too large or contains a character that cannot be stored"


async def invalid_request(request, error: RequestValidationError):
    # Leave out "input": it repeats passwords, and Infinity in it cannot be written as JSON.
    errors = [{key: value for key, value in item.items() if key != "input"} for item in error.errors()]
    return JSONResponse({"detail": jsonable_encoder(errors)}, 422)


async def database_error(request, error: DBAPIError):
    # SQLSTATE class 22, "data exception": the value itself is the problem. Anything else is a server error.
    if not (getattr(error.orig, "sqlstate", None) or "").startswith("22"):
        raise error
    logger.warning("%s %s: value refused by the database (%s)", request.method, request.url.path, error.orig.sqlstate)
    return JSONResponse({"detail": DETAIL}, 422)


async def overflow(request, error: OverflowError):
    logger.warning("%s %s: value out of range", request.method, request.url.path, exc_info=error)
    return JSONResponse({"detail": DETAIL}, 422)


def add_bad_input_handlers(application):
    application.add_exception_handler(RequestValidationError, invalid_request)
    application.add_exception_handler(DBAPIError, database_error)
    application.add_exception_handler(OverflowError, overflow)
