// Electron main process. Security: contextIsolation on, nodeIntegration off, sandbox on.
import { app, BrowserWindow, dialog, ipcMain, net, Notification, protocol, safeStorage, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cancelGoogleMail, connectGoogleMail } from "./google-mail.cjs";

const DEV_SERVER_URL = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
const RENDERER_DIR = path.join(__dirname, "..", "dist");
const SECURE_STORE_FILE = () => path.join(app.getPath("userData"), "secure-store.json");

// The production renderer is served from app://./ so the backend can allow the "app://." origin.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function createWindow(): void {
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
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const destination = new URL(url);
    const allowed = DEV_SERVER_URL ? destination.origin === new URL(DEV_SERVER_URL).origin
      : destination.protocol === "app:" && destination.host === ".";
    if (!allowed) event.preventDefault();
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
  } else {
    void window.loadURL("app://./index.html");
  }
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

app.whenReady().then(() => {
  protocol.handle("app", (request) => {
    const requestPath = decodeURIComponent(new URL(request.url).pathname);
    const filePath = path.normalize(path.join(RENDERER_DIR, requestPath));
    const relative = path.relative(RENDERER_DIR, filePath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
  });
  registerIpc();
  createWindow();
  checkSignedReleases();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  cancelGoogleMail();
  if (process.platform !== "darwin") app.quit();
});
