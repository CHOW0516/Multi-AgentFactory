import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { window.history.pushState({}, "", "/"); vi.resetModules(); });

it("screens served by the server at /app/ call that same server", async () => {
  window.history.pushState({}, "", "/app/index.html");
  const client = await import("../../src/api/client");
  expect(client.API_BASE_URL).toBe(window.location.origin);
  expect(client.WS_URL).toBe(window.location.origin.replace(/^http/, "ws") + "/ws");
});
