"""Limits on every HTTP request, applied before a route or its login check runs."""

from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

MAX_BODY_BYTES = 2 * 1024 * 1024
# The two file upload routes accept 20 MB files (MAX_DOCUMENT_BYTES); leave room for the multipart framing.
MAX_UPLOAD_BYTES = 21 * 1024 * 1024
TOO_LARGE = "The request is too large"


class HttpGuard:
    """FastAPI reads a whole body before it checks the login, so without a limit anyone could fill the memory."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        is_upload = (
            headers.get(b"content-type", b"").lower().startswith(b"multipart/form-data")
            and b"authorization" in headers
        )
        limit = MAX_UPLOAD_BYTES if is_upload else MAX_BODY_BYTES
        length = headers.get(b"content-length", b"0")
        if length.isdigit() and int(length) > limit:
            await JSONResponse({"detail": TOO_LARGE}, 413)(scope, receive, send)
            return
        if b"%00" in scope.get("query_string", b""):
            # PostgreSQL text cannot hold it. A streamed export would only fail after it had answered 200.
            await JSONResponse({"detail": "The address contains a null character"}, 422)(scope, receive, send)
            return
        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:  # a chunked body carries no length
                raise HTTPException(413, TOO_LARGE)
            return message

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), (b"x-content-type-options", b"nosniff")]
            await send(message)

        await self.app(scope, limited_receive, send_with_headers)
