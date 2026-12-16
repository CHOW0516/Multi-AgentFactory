// Keeps the installed app on the newest screens. The server hosts the latest build at /app/
// (redeployed on every merge). Once a minute we compare the server's build id with ours; when it
// differs, we move to the server's screens as soon as the user has been idle for a minute and is
// not typing, keeping the current page.

import { API_BASE_URL, USE_MOCKS } from "../api/client";

const CHECK_EVERY_MS = 60_000;
const IDLE_BEFORE_REFRESH_MS = 60_000;

async function readBuildId(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as { build?: unknown };
    return typeof body.build === "string" ? body.build : null;
  } catch {
    return null;
  }
}

function isTyping(): boolean {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && (focused.isContentEditable || focused.matches("input, textarea, select"));
}

export function startUiUpdateChecks(): void {
  if (import.meta.env.DEV || USE_MOCKS || !API_BASE_URL) return;
  const serverUiUrl = `${API_BASE_URL}/app/`;
  let lastActivityAt = Date.now();
  for (const eventType of ["keydown", "pointerdown", "wheel"]) {
    window.addEventListener(eventType, () => { lastActivityAt = Date.now(); }, { capture: true, passive: true });
  }

  let ownBuildId: string | null = null;
  let newerBuildReady = false;
  const check = async () => {
    if (!newerBuildReady) {
      ownBuildId ??= await readBuildId("./version.json");
      const serverBuildId = await readBuildId(`${serverUiUrl}version.json`);
      newerBuildReady = Boolean(ownBuildId && serverBuildId && serverBuildId !== ownBuildId);
    }
    if (newerBuildReady && Date.now() - lastActivityAt >= IDLE_BEFORE_REFRESH_MS && !isTyping()) {
      window.location.href = `${serverUiUrl}index.html${window.location.hash}`;
    }
  };
  window.setInterval(() => { void check(); }, CHECK_EVERY_MS);
}
