import { createServer } from "node:http";

let cancelActive: (() => void) | undefined;

export function cancelGoogleMail(): void { cancelActive?.(); }

export async function connectGoogleMail(apiBase: string, sessionToken: string, openBrowser: (url: string) => Promise<void>): Promise<void> {
  if (cancelActive) throw new Error("A Google connection is already in progress.");
  const base = new URL(apiBase);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash || !sessionToken) {
    throw new Error("Invalid API connection.");
  }
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base.toString().replace(/\/$/, "")}/api/integrations/google/${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000), redirect: "error",
    });
    if (!response.ok) {
      let detail = "";
      try {
        const err = await response.json() as { detail?: unknown };
        if (typeof err?.detail === "string") detail = err.detail;
      } catch { /* ignore non-JSON error body */ }
      throw new Error(detail || "Google connection was refused. Check mailbox status and reconnect.");
    }
    return response.json() as Promise<Record<string, unknown>>;
  };
  return new Promise<void>((resolve, reject) => {
    let expectedState = "", completing = false, finished = false;
    const server = createServer(async (request, response) => {
      const address = server.address();
      const port = address && typeof address !== "string" ? address.port : 0;
      const url = URL.parse(request.url ?? "/", `http://127.0.0.1:${port}`);
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Security-Policy", "default-src 'none'");
      response.setHeader("Connection", "close");
      if (request.method !== "GET" || request.headers.host !== `127.0.0.1:${port}` || url?.pathname !== "/oauth/google/callback"
          || !expectedState || url.searchParams.get("state") !== expectedState || completing || (request.url?.length ?? 0) > 6000) {
        response.writeHead(400).end("Invalid connection response."); return;
      }
      completing = true;
      try {
        const code = url.searchParams.get("code");
        if (!code || url.searchParams.has("error")) throw new Error("Google consent was cancelled. Reconnect to try again.");
        await post("connect/complete", { code, state: expectedState });
        response.end("Mailbox connected. Return to Factory Commit.");
        finish();
      } catch (err) {
        const message = err instanceof Error && err.message ? err.message : "Connection did not complete. Check mailbox status and reconnect.";
        response.writeHead(400).end(message);
        finish(new Error(message));
      }
    });
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer); cancelActive = undefined;
      server.close(); if (error) server.closeAllConnections();
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(new Error("Google connection expired after ten minutes. Reconnect to try again.")), 600_000);
    server.headersTimeout = 5000;
    server.requestTimeout = 5000;
    cancelActive = () => finish(new Error("Google connection cancelled."));
    server.on("error", () => finish(new Error("Could not open the local Google callback.")));
    server.listen(0, "127.0.0.1", async () => {
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error();
        const redirect = `http://127.0.0.1:${address.port}/oauth/google/callback`;
        const data = await post("connect/start", { redirect_uri: redirect });
        const auth = new URL(String(data.authorization_url));
        if (auth.origin !== "https://accounts.google.com" || auth.pathname !== "/o/oauth2/v2/auth") throw new Error();
        expectedState = auth.searchParams.get("state") ?? "";
        if (!expectedState) throw new Error();
        await openBrowser(auth.toString());
      } catch { finish(new Error("Could not start Google connection. Check API configuration and mailbox status.")); }
    });
  });
}
