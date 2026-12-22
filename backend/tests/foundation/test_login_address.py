"""The online server must see each visitor's own address, or one person's wrong passwords lock out everybody."""

import re
from pathlib import Path

import pytest
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

START_SCRIPT = Path(__file__).resolve().parents[3] / "deploy" / "render" / "start.sh"


def trusted_proxies() -> str:
    script = START_SCRIPT.read_text()
    names = ("PRIVATE_PROXIES", "CLOUDFLARE_IPV4", "CLOUDFLARE_IPV6")
    assert "$PRIVATE_PROXIES,$CLOUDFLARE_IPV4,$CLOUDFLARE_IPV6" in script
    return ",".join(re.search(rf'^{name}="(.+)"$', script, re.M).group(1) for name in names)


@pytest.mark.parametrize("forwarded, visitor", [
    ("203.0.113.9", "203.0.113.9"),
    ("203.0.113.9, 10.1.1.1", "203.0.113.9"),
    ("203.0.113.9, 172.70.1.1, 10.1.1.1", "203.0.113.9"),
    ("203.0.113.9, 2606:4700::1", "203.0.113.9"),
    ("1.2.3.4, 203.0.113.9, 172.70.1.1", "203.0.113.9"),  # the visitor made up the first address
])
async def test_visitor_address_behind_render_and_cloudflare(forwarded, visitor):
    seen = {}

    async def app(scope, receive, send):
        seen["client"] = scope["client"][0]

    middleware = ProxyHeadersMiddleware(app, trusted_hosts=trusted_proxies())
    await middleware(
        {"type": "http", "client": ("10.0.0.5", 1234), "headers": [(b"x-forwarded-for", forwarded.encode())]},
        None, None,
    )
    assert seen["client"] == visitor
