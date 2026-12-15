"""Conservative local estimates for preflight and unreported provider usage."""

import json
import math
from dataclasses import dataclass

from app.core.config import settings


@dataclass(frozen=True)
class Limits:
    context: int
    max_output: int


def model_limits(model: str) -> Limits:
    try:
        context, output = json.loads(settings.ai_model_limits)[model]
        if type(context) is int and type(output) is int and context > 0 and output > 0:
            return Limits(context, output)
    except (ValueError, TypeError, KeyError):
        pass
    return Limits(128000, 8192)


def estimate_tokens(value: str | dict | list) -> int:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    if text.isascii():
        return math.ceil(len(text) / 3)
    # Non-ASCII scripts can use several tokens per character; English's ratio undercounts them.
    # C-speed equivalent of counting ASCII chars + UTF-8 bytes of non-ASCII chars.
    ascii_count = len(text.encode("ascii", "ignore"))
    non_ascii_bytes = len(text.encode("utf-8")) - ascii_count
    return math.ceil(ascii_count / 3) + non_ascii_bytes


def estimate_request_tokens(request: dict) -> int:
    messages, attachment_tokens = [], 0
    for message in request.get("messages", []):
        content = message.get("content")
        if isinstance(content, list):
            parts = []
            for part in content:
                if part.get("type") == "image_url":
                    # shortcut: reserve 32768 tokens/PDF, 4096/image; use page/resolution counts when available.
                    url = part["image_url"]["url"]
                    attachment_tokens += 32768 if url.startswith("data:application/pdf;") else 4096
                    parts.append({"type": "image_url"})
                else:
                    parts.append(part)
            message = {**message, "content": parts}
        messages.append(message)
    return (
        estimate_tokens(messages)
        + attachment_tokens
        + estimate_tokens(request.get("tools", []))
        + estimate_tokens(request.get("response_format", {}))
        + 8 * len(request.get("messages", []))
        + 3
    )
