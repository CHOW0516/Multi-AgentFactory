import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

// Dedicated Agent Map burst performance probe (P5).
// Uses isolated fixtures (in-page fetch + controllable WebSocket) and a private localhost port.
// Run against either a production preview (`--mode=production`, after `npm run build`)
// or a Vite dev server (`--mode=development`).

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, value = "true"] = arg.replace(/^--/, "").split("=");
    return [key, value];
  }),
);

const mode = args.mode === "development" ? "development" : "production";
const port = Number(args.port ?? (mode === "production" ? 5181 : 5182));
const durationMs = Number(args.duration ?? 3000);
const baseUrl = args.url ?? `http://127.0.0.1:${port}`;
const desktopDir = resolve(import.meta.dirname, "../..");

const SCENARIOS = [
  { name: "idle", offeredRate: 0, orbit: false },
  { name: "burst_50", offeredRate: 50, orbit: false },
  { name: "burst_200", offeredRate: 200, orbit: false },
  { name: "burst_200_orbit", offeredRate: 200, orbit: true },
];

async function waitForServer(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch { /* wait */ }
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startServer() {
  if (args.url) return null;
  const viteCli = resolve(desktopDir, "node_modules/vite/bin/vite.js");
  const viteArgs = mode === "production"
    ? [viteCli, "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"]
    : [viteCli, "--host", "127.0.0.1", "--port", String(port), "--strictPort"];
  const child = spawn(process.execPath, viteArgs, {
    cwd: desktopDir,
    env: { ...process.env, VITE_USE_MOCKS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return child;
}

function stopServer(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    child.once("exit", done);
    child.kill();
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      done();
    }, 3000);
  });
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Number(sorted[index].toFixed(2));
}

async function runScenario(browser, motion, scenario) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 970 },
    reducedMotion: motion === "reduced" ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.addInitScript(() => {
    const user = {
      id: "00000000-0000-4000-8000-000000000901",
      name: "Probe Manager",
      email: "manager@factory.local",
      role: "manager",
      backup_approver_id: null,
      is_active: true,
    };
    window.sessionStorage.setItem("secure:auth-token", "probe-token");
    window.sessionStorage.setItem("secure:auth-user", JSON.stringify(user));

    let commits = 0;
    window.__probeReact = {
      reset() { commits = 0; },
      commits() { return commits; },
    };
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject(renderer) {
        const id = this.renderers.size + 1;
        this.renderers.set(id, renderer);
        return id;
      },
      onCommitFiberRoot() { commits++; },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      isDisabled: false,
    };

    const agentNames = ["orchestrator", "order", "material", "planning", "quality", "monitoring", "maintenance"];
    const agentFixture = agentNames.map((name) => ({
      name,
      job_scope: `Handles ${name} tasks.`,
      uses_llm: name === "orchestrator" || name === "order",
      queue_depth: 0,
      in_progress: 0,
      success_rate_today: 0.98,
      average_latency_ms: 120,
      tokens_today: 0,
      cost_today_usd: 0,
      dead_letter_count: 0,
      last_seen: null,
    }));

    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/api/")) {
        const path = url.split("/api")[1].split("?")[0];
        if (path === "/agents") return Response.json(agentFixture);
        if (path === "/health") return Response.json({ status: "ok", database: true, app_mode: "production" });
        if (path === "/orders") return Response.json({ items: [], total: 0, page: 1, page_size: 100 });
        if (path === "/notifications") return Response.json([]);
        if (path === "/floor") return Response.json({ machines: [], orders_in_production: 0, pending_approvals: 0 });
        return Response.json([]);
      }
      return originalFetch(input, init);
    };

    const NativeWebSocket = window.WebSocket;
    window.__probeSocket = null;
    class ProbeWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = ProbeWebSocket.CONNECTING;
      onopen = null;
      onmessage = null;
      onclose = null;
      onerror = null;
      constructor(url) {
        this.url = url;
        window.__probeSocket = this;
        queueMicrotask(() => {
          if (this.readyState !== ProbeWebSocket.CONNECTING) return;
          this.readyState = ProbeWebSocket.OPEN;
          this.onopen?.({ type: "open" });
        });
      }
      send() {}
      close() {
        this.readyState = ProbeWebSocket.CLOSED;
        // Intentionally suppress delayed close callback here so dev StrictMode
        // does not confound Agent Map measurements with the shared WS onclose bug.
      }
      deliver(payload) {
        if (this.readyState !== ProbeWebSocket.OPEN) return;
        this.onmessage?.({ data: JSON.stringify(payload) });
      }
    }
    window.WebSocket = new Proxy(NativeWebSocket, {
      construct(target, argList, newTarget) {
        const [url] = argList;
        if (typeof url === "string" && url.includes("/ws")) {
          return new ProbeWebSocket(url);
        }
        return Reflect.construct(target, argList, newTarget);
      },
    });
  });

  try {
    await page.goto(`${baseUrl}/#/agent-map`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Agent map", exact: true })).toBeVisible();
    await expect(page.getByTestId("agent-node-planning")).toBeVisible();
    await page.waitForTimeout(350);

    let orbitOrigin = null;
    if (scenario.orbit) {
      const box = await page.locator(".floor-model").boundingBox();
      orbitOrigin = { x: box.x + box.width * 0.25, y: box.y + box.height * 0.6 };
      await page.mouse.move(orbitOrigin.x, orbitOrigin.y);
      await page.mouse.down({ button: "left" });
    }

    const metrics = await page.evaluate(async ({ offeredRate, durationMs, orbitOrigin }) => {
      const agents = ["order", "material", "planning", "quality", "monitoring", "maintenance"];
      const actions = {
        order: "extract_document",
        material: "check_and_hold",
        planning: "plan_order",
        quality: "create_qc_plan",
        monitoring: "record_machine_status",
        maintenance: "check_machine",
      };
      const svg = document.querySelector(".floor-model");
      const frameTimes = [];
      let delivered = 0;
      let expectedFailures = 0;
      let stopped = false;

      window.__probeReact.reset();
      const started = performance.now();
      let previousFrame;

      function nextFrame(now) {
        if (previousFrame !== undefined) frameTimes.push(now - previousFrame);
        previousFrame = now;
        const elapsed = now - started;
        if (orbitOrigin && svg) {
          const t = Math.min(1, elapsed / durationMs);
          svg.dispatchEvent(new PointerEvent("pointermove", {
            pointerId: 1,
            buttons: 1,
            clientX: orbitOrigin.x + t * 220,
            clientY: orbitOrigin.y + Math.sin(t * Math.PI * 2) * 45,
            bubbles: true,
          }));
        }
        if (!stopped) requestAnimationFrame(nextFrame);
      }
      requestAnimationFrame(nextFrame);

      function sendMessage(index) {
        const agent = agents[index % agents.length];
        const isResult = index % 2 === 1;
        const failed = isResult && index % 10 === 9;
        if (failed) expectedFailures++;
        const nowIso = new Date().toISOString();
        const id = `probe-msg-${index}`;
        window.__probeSocket?.deliver({
          type: "agent_message",
          at: nowIso,
          data: {
            message_id: id,
            correlation_id: `corr-${Math.floor(index / 2)}`,
            order_id: null,
            type: isResult ? "result" : "task",
            from_agent: isResult ? agent : "orchestrator",
            to_agent: isResult ? "orchestrator" : agent,
            action: actions[agent],
            payload: {},
            status: isResult ? (failed ? "failed" : "ok") : null,
            notes: null,
            attempt: 1,
            in_reply_to: isResult ? `probe-msg-${index - 1}` : null,
            reply_by: null,
            sent_at: nowIso,
            latency_ms: isResult ? 25 : null,
            tokens_in: 0,
            tokens_out: 0,
            cost_usd: 0,
          },
        });
        delivered++;
      }

      await new Promise((done) => {
        if (offeredRate <= 0) {
          setTimeout(done, durationMs);
          return;
        }
        const maxTotal = Math.round((offeredRate * durationMs) / 1000);
        function pump() {
          const elapsed = performance.now() - started;
          if (elapsed >= durationMs) {
            done();
            return;
          }
          const target = Math.min(maxTotal, Math.floor((elapsed * offeredRate) / 1000) + 1);
          while (delivered < target) sendMessage(delivered);
          setTimeout(pump, 4);
        }
        pump();
      });

      const elapsedMs = performance.now() - started;
      stopped = true;
      const commitsDuringBurst = window.__probeReact.commits();

      // Wait briefly so any trailing coalesced flush settles and verify counters.
      await new Promise((done) => setTimeout(done, 250));
      const metricsMap = Object.fromEntries(
        Array.from(document.querySelectorAll(".floor-metric")).map((el) => [
          el.querySelector("dt")?.textContent?.trim(),
          el.querySelector("dd")?.textContent?.trim(),
        ]),
      );
      const commitsAfterSettle = window.__probeReact.commits();
      const activeTokens = document.querySelectorAll('[data-testid="agent-token"]').length;

      return {
        elapsedMs: Number(elapsedMs.toFixed(1)),
        delivered,
        expectedFailures,
        commitsDuringBurst,
        commitsAfterSettle,
        frameTimes,
        displayedRate: Number(metricsMap["Messages / min"] ?? -1),
        displayedFailures: Number(metricsMap["Failures observed today"] ?? -1),
        activeTokens,
      };
    }, { offeredRate: scenario.offeredRate, durationMs, orbitOrigin });

    if (scenario.orbit) {
      await page.mouse.up({ button: "left" });
    }

    const sorted = [...metrics.frameTimes].sort((a, b) => a - b);
    const totalFrameMs = sorted.reduce((sum, value) => sum + value, 0);
    return {
      mode,
      motion,
      scenario: scenario.name,
      offeredRate: scenario.offeredRate,
      durationMs: metrics.elapsedMs,
      delivered: metrics.delivered,
      actualDeliveredPerSec: Number((metrics.delivered * 1000 / metrics.elapsedMs).toFixed(1)),
      reactCommits: metrics.commitsDuringBurst,
      reactCommitsAfterSettle: metrics.commitsAfterSettle,
      frameCount: sorted.length,
      fps: totalFrameMs ? Number((sorted.length * 1000 / totalFrameMs).toFixed(1)) : 0,
      frameP50Ms: percentile(sorted, 0.5),
      frameP95Ms: percentile(sorted, 0.95),
      frameP99Ms: percentile(sorted, 0.99),
      frameMaxMs: sorted.length ? Number(sorted.at(-1).toFixed(2)) : 0,
      displayedRate: metrics.displayedRate,
      displayedFailures: metrics.displayedFailures,
      expectedFailures: metrics.expectedFailures,
      countersExact: metrics.displayedRate === metrics.delivered && metrics.displayedFailures === metrics.expectedFailures,
      activeTokens: metrics.activeTokens,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}

const server = startServer();
const browser = await chromium.launch({ headless: true });
const browserVersion = browser.version();
const results = [];
try {
  await waitForServer(baseUrl);
  for (const motion of ["animated", "reduced"]) {
    for (const scenario of SCENARIOS) {
      const result = await runScenario(browser, motion, scenario);
      results.push(result);
    }
  }
  console.log(JSON.stringify({
    mode,
    node: process.version,
    chromium: browserVersion,
    viewport: "1440x970",
    durationMs,
    results,
  }, null, 2));
} finally {
  await browser.close();
  await stopServer(server);
}
