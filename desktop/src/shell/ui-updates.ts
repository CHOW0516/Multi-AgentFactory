// Keeps the installed app on the newest screens. The server hosts the latest build at /app/
// (redeployed on every merge). Once a minute we compare the server's build id with ours; when it
// differs, we move to the server's screens as soon as the user has been idle for a minute and is
// not typing, keeping the current page. When nobody is logged in there is no work to lose, so we
// move after only a few quiet seconds, even with the cursor in the password box.

import { API_BASE_URL, USE_MOCKS } from "../api/client";
import { useAuthStore } from "./auth-store";

const TICK_MS = 5_000;
const ASK_SERVER_EVERY_MS = 60_000;
const IDLE_BEFORE_REFRESH_MS = 60_000;
const IDLE_BEFORE_REFRESH_LOGGED_OUT_MS = 5_000;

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
  let lastAskedAt = 0;
  const check = async () => {
    if (!newerBuildReady && Date.now() - lastAskedAt >= ASK_SERVER_EVERY_MS) {
      lastAskedAt = Date.now();
      ownBuildId ??= await readBuildId("./version.json");
      const serverBuildId = await readBuildId(`${serverUiUrl}version.json`);
      newerBuildReady = Boolean(ownBuildId && serverBuildId && serverBuildId !== ownBuildId);
    }
    if (!newerBuildReady) return;
    const auth = useAuthStore.getState();
    const loggedOut = auth.ready && !auth.token;
    const idleFor = Date.now() - lastActivityAt;
    const safeToMove = loggedOut ? idleFor >= IDLE_BEFORE_REFRESH_LOGGED_OUT_MS : idleFor >= IDLE_BEFORE_REFRESH_MS && !isTyping();
    // A page with unsaved work refuses "beforeunload"; ask it here so an idle user gets no question about closing.
    if (!safeToMove || !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))) return;
    const newest = `${serverUiUrl}index.html`;
    // Going to the address that is already open only moves within the page, so screens from the server reload instead.
    if (window.location.href.split("#")[0] === newest) window.location.reload();
    else window.location.href = newest + window.location.hash;
  };
  window.setInterval(() => { void check(); }, TICK_MS);
}
