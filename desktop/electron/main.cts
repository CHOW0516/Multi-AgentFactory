// Electron main process. Security: contextIsolation on, nodeIntegration off, sandbox on.
import { app, BrowserWindow, dialog, ipcMain, net, Notification, protocol, safeStorage, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cancelGoogleMail, connectGoogleMail } from "./google-mail.cjs";

const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL;
const RENDERER_DIR = path.join(__dirname, "..", "dist");
const BUILT_IN_UI_URL = "app://./index.html";
const SECURE_STORE_FILE = () => path.join(app.getPath("userData"), "secure-store.json");

// The production renderer is served from app://./ so the backend can allow the "app://." origin.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// The server hosts the newest screens at <server>/app/ (redeployed on every merge). Use them when the
// server answers; otherwise fall back to the screens built into this app.
async function findServerUiUrl(): Promise<string | null> {
  try {
    const versionFile = JSON.parse(await fs.readFile(path.join(RENDERER_DIR, "version.json"), "utf8")) as { apiBaseUrl?: unknown };
    if (typeof versionFile.apiBaseUrl !== "string" || !/^https?:\/\//.test(versionFile.apiBaseUrl)) return null;
    const serverUiUrl = `${versionFile.apiBaseUrl}/app/`;
    const response = await net.fetch(`${serverUiUrl}version.json`, { signal: AbortSignal.timeout(5000) });
    return response.ok ? serverUiUrl : null;
  } catch {
    return null;
  }
}

async function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 800,
    title: "Factory Commit",
    backgroundColor: "#f7f7f5",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Open external links in the system browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "question", buttons: ["Keep editing", "Discard changes"], defaultId: 0, cancelId: 0,
      title: "Unsaved floor changes", message: "Discard unsaved floor changes and close?",
      detail: "The last saved layout will be kept.",
    });
    if (choice === 1) event.preventDefault();
  });
  if (DEV_SERVER_URL) {
    void window.loadURL(DEV_SERVER_URL);
    return;
  }
  const serverUiUrl = await findServerUiUrl();
  // Only our own screens may load in this window (built-in, or the server's /app/).
  window.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://./") && !(serverUiUrl && url.startsWith(serverUiUrl))) event.preventDefault();
  });
  window.webContents.on("did-fail-load", (_event, _code, _description, url, isMainFrame) => {
    if (isMainFrame && serverUiUrl && url.startsWith(serverUiUrl)) void window.loadURL(BUILT_IN_UI_URL);
  });
  void window.loadURL(serverUiUrl ? `${serverUiUrl}index.html` : BUILT_IN_UI_URL);
}

async function readSecureStore(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await fs.readFile(SECURE_STORE_FILE(), "utf8"));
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

  ipcMain.handle("desktop:secureGet", async (_event, key: string) => {
    const stored = (await readSecureStore())[key];
    if (!stored) return null;
    return safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(Buffer.from(stored, "base64"))
      : Buffer.from(stored, "base64").toString("utf8");
  });

  ipcMain.handle("desktop:secureSet", async (_event, key: string, value: string | null) => {
    const store = await readSecureStore();
    if (value === null) {
      delete store[key];
    } else {
      const encrypted = safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(value)
        : Buffer.from(value, "utf8");
      store[key] = encrypted.toString("base64");
    }
    await fs.writeFile(SECURE_STORE_FILE(), JSON.stringify(store), { mode: 0o600 });
  });
}

app.whenReady().then(() => {
  protocol.handle("app", (request) => {
    const requestPath = decodeURIComponent(new URL(request.url).pathname);
    const filePath = path.normalize(path.join(RENDERER_DIR, requestPath));
    if (!filePath.startsWith(RENDERER_DIR)) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
  });
  registerIpc();
  void createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  cancelGoogleMail();
  if (process.platform !== "darwin") app.quit();
});
