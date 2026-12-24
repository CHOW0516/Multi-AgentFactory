// Electron main process. Security: contextIsolation on, nodeIntegration off, sandbox on.
import { app, BrowserWindow, dialog, ipcMain, net, Notification, protocol, safeStorage, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cancelGoogleMail, connectGoogleMail } from "./google-mail.cjs";

const DEV_SERVER_URL = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
const RENDERER_DIR = path.join(__dirname, "..", "dist");
const BUILT_IN_UI_URL = "app://./index.html";
const SERVER_WAIT_MS = 60_000;
const SECURE_STORE_FILE = () => path.join(app.getPath("userData"), "secure-store.json");

// The production renderer is served from app://./ so the backend can allow the "app://." origin.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// The server hosts the newest screens at <server>/app/ (redeployed on every merge). Use them when the
// server answers; otherwise fall back to the screens built into this app.
async function readServerUiUrl(): Promise<string | null> {
  try {
    const versionFile = JSON.parse(await fs.readFile(path.join(RENDERER_DIR, "version.json"), "utf8")) as { apiBaseUrl?: unknown };
    if (typeof versionFile.apiBaseUrl !== "string" || !/^https?:\/\//.test(versionFile.apiBaseUrl)) return null;
    return new URL("/app/", versionFile.apiBaseUrl).href;
  } catch {
    return null;
  }
}

// A sleeping free-tier server can take up to a minute to wake, so keep trying until then.
async function serverAnswers(serverUiUrl: string): Promise<boolean> {
  const giveUpAt = Date.now() + SERVER_WAIT_MS;
  while (Date.now() < giveUpAt) {
    try {
      const timeout = Math.max(1000, Math.min(15_000, giveUpAt - Date.now()));
      const response = await net.fetch(`${serverUiUrl}version.json`, { signal: AbortSignal.timeout(timeout), redirect: "error" });
      if (response.ok) return true;
    } catch {
      // not awake yet
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}

const CONNECTING_PAGE = "data:text/html;charset=utf-8," + encodeURIComponent(
  `<!doctype html><title>Factory Commit</title><body style="margin:0;height:100vh;display:flex;align-items:center;
  justify-content:center;background:#f7f7f5;font:16px system-ui,sans-serif;color:#444">Connecting to server…</body>`);

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    // Small enough for a 1366x768 laptop with its taskbar.
    minWidth: 1024,
    minHeight: 700,
    title: "Factory Commit",
    backgroundColor: "#f7f7f5",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged, // they would show the login of whoever left the app open
    },
  });
  // The app uses no camera, microphone, location or other browser permission, so a page never gets one.
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  // Open external links in the system browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  let serverUiUrl: string | null = null;
  const guardNavigation = (event: { preventDefault(): void }, url: string) => {
    const destination = new URL(url);
    const allowed = DEV_SERVER_URL ? destination.origin === new URL(DEV_SERVER_URL).origin
      : (destination.protocol === "app:" && destination.host === ".")
        || (serverUiUrl !== null && destination.href.startsWith(serverUiUrl));
    if (!allowed) event.preventDefault();
  };
  window.webContents.on("will-navigate", guardNavigation);
  window.webContents.on("will-redirect", guardNavigation);
  window.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "question", buttons: ["Keep editing", "Discard changes"], defaultId: 0, cancelId: 0,
      title: "Unsaved floor changes", message: "Discard unsaved floor changes and close?",
      detail: "The last saved layout will be kept.",
    });
    if (choice === 1) event.preventDefault();
  });
  // A crashed page is a blank window. Load it again, at most once a minute.
  let reloadedAt = 0;
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit") return;
    setTimeout(() => {
      if (window.isDestroyed()) return;
      reloadedAt = Date.now();
      window.webContents.reload();
    }, Math.max(0, reloadedAt + 60_000 - Date.now()));
  });
  if (DEV_SERVER_URL) {
    void window.loadURL(DEV_SERVER_URL);
    return;
  }
  // The server's screens stay allowed even when we start on the built-in ones, so the app can
  // move to them later once the server is awake (see src/shell/ui-updates.ts).
  serverUiUrl = await readServerUiUrl();
  void window.loadURL(CONNECTING_PAGE);
  const useServerUi = serverUiUrl !== null && await serverAnswers(serverUiUrl);
  if (window.isDestroyed()) return;
  window.webContents.on("did-fail-load", (_event, _code, _description, url, isMainFrame) => {
    if (isMainFrame && serverUiUrl && url.startsWith(serverUiUrl)) void window.loadURL(BUILT_IN_UI_URL);
  });
  // During a deploy the server can answer with an error page, which is not a failed load.
  window.webContents.on("did-navigate", (_event, url, httpStatus) => {
    if (httpStatus >= 400 && serverUiUrl && url.startsWith(serverUiUrl)) void window.loadURL(BUILT_IN_UI_URL);
  });
  void window.loadURL(useServerUi ? `${serverUiUrl}index.html` : BUILT_IN_UI_URL);
}

async function readSecureStore(): Promise<Record<string, string>> {
  try {
    return { ...JSON.parse(await fs.readFile(SECURE_STORE_FILE(), "utf8")) }; // a damaged file can hold just "null"
  } catch {
    return {};
  }
}

function registerIpc(): void {
  ipcMain.handle("desktop:googleMailConnect", (event, apiBase: string, token: string) => {
    if (event.senderFrame !== event.sender.mainFrame || typeof apiBase !== "string" || typeof token !== "string") {
      throw new Error("Invalid mailbox connection request.");
    }
    return connectGoogleMail(apiBase, token, (url) => shell.openExternal(url));
  });
  ipcMain.handle("desktop:googleMailCancel", () => cancelGoogleMail());
  ipcMain.handle("desktop:notify", (_event, title: string, body: string) => {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  });

  ipcMain.handle("desktop:openFile", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openFile"],
      filters: [{ name: "Purchase orders", extensions: ["pdf", "png", "jpg", "jpeg", "docx", "xlsx"] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    const data = await fs.readFile(filePath);
    return { name: path.basename(filePath), data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) };
  });

  const session = new Map<string, string>();
  const canPersist = () => safeStorage.isEncryptionAvailable()
    && (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text");
  let writes = Promise.resolve();
  ipcMain.handle("desktop:secureGet", async (_event, key: string) => {
    await writes;
    if (session.has(key) || !canPersist()) return session.get(key) ?? null;
    const stored = (await readSecureStore())[key];
    if (!stored) return null;
    try {
      return safeStorage.decryptString(Buffer.from(stored, "base64"));
    } catch {
      return null; // Legacy unencrypted values require a fresh sign-in.
    }
  });

  ipcMain.handle("desktop:secureSet", (_event, key: string, value: string | null) => {
    const write = writes.then(async () => {
      const store = await readSecureStore();
      delete store[key];
      session.delete(key);
      if (value !== null) {
        if (canPersist()) store[key] = safeStorage.encryptString(value).toString("base64");
        else session.set(key, value);
      }
      const file = SECURE_STORE_FILE();
      await fs.writeFile(file + ".tmp", JSON.stringify(store), { mode: 0o600 });
      await fs.rename(file + ".tmp", file);
    });
    writes = write.catch(() => {});
    return write;
  });
}

function checkSignedReleases() {
  if (!app.isPackaged || process.platform !== "win32" || require("../package.json").factorySignedUpdates !== true) return;
  const { autoUpdater } = require("electron-updater") as typeof import("electron-updater");
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", () => console.warn("Desktop update unavailable"));
  const check = () => { void autoUpdater.checkForUpdates().catch(() => {}); };
  check();
  setInterval(check, 6 * 60 * 60 * 1000).unref();
}

// One running app only: two would overwrite each other's saved login. Starting it again shows the open window.
if (!app.requestSingleInstanceLock()) app.exit();
app.on("second-instance", () => {
  const [window] = BrowserWindow.getAllWindows();
  if (window?.isMinimized()) window.restore();
  window?.focus();
});

app.whenReady().then(() => {
  protocol.handle("app", (request) => {
    const requestPath = decodeURIComponent(new URL(request.url).pathname);
    const filePath = path.normalize(path.join(RENDERER_DIR, requestPath));
    const relative = path.relative(RENDERER_DIR, filePath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
  });
  registerIpc();
  void createWindow();
  checkSignedReleases();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  cancelGoogleMail();
  if (process.platform !== "darwin") app.quit();
});
