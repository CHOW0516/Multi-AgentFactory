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
    ascii_count = sum(char.isascii() for char in text)
    # Non-ASCII scripts can use several tokens per character; English's ratio undercounts them.
    return math.ceil(ascii_count / 3) + sum(len(char.encode("utf-8")) for char in text if not char.isascii())


def estimate_request_tokens(request: dict) -> int:
    return (
        estimate_tokens(request.get("messages", []))
        + estimate_tokens(request.get("tools", []))
        + estimate_tokens(request.get("response_format", {}))
        + 8 * len(request.get("messages", []))
        + 3
    )
