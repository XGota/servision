import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, app, dialog, ipcMain, nativeTheme, net, protocol, safeStorage, session, type IpcMainInvokeEvent } from "electron";
import {
  DEFAULT_API_BASE,
  IPC_CHANNELS,
  type FloorSnapshot,
  type PairResult,
  type PrintResult,
  type StationEvent,
  type StationStatus,
  type UnpairResult,
} from "../shared/ipc.ts";
import { checkApiBase } from "./api-base.ts";
import { buildCsp } from "./csp.ts";
import { devServerUrl, isTrustedUrl } from "./trust.ts";
import { headerUrlFilter, rewriteHeaders, type HeaderPolicy } from "./headers.ts";
import { Station } from "./station.ts";

/**
 * Electron glue: windows, the app:// protocol, the CSP, IPC. The logic is in `station.ts`.
 *
 * The renderer is served from `servision-station://app/` (not file://) so every response can
 * carry a Content-Security-Policy header. Nothing remote is loaded and the renderer makes no connections
 * at all (CSP connect-src 'none'): this process holds the station token, talks to the backend (REST and
 * WebSocket) and pushes typed events to the renderer.
 */

const SCHEME = "servision-station";
const APP_ORIGIN = `${SCHEME}://app`;
/** Set by `electron-vite dev`. Absent in a built app. */
const DEV_URL = devServerUrl(process.env["ELECTRON_RENDERER_URL"], app.isPackaged);

app.setName("Servision Station");
app.setPath("userData", process.env["SERVISION_STATION_DATA_DIR"] ?? join(app.getPath("appData"), "servision-station"));

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const apiBase = checkApiBase(process.env["SERVISION_API_URL"] ?? DEFAULT_API_BASE, { isPackaged: app.isPackaged }); // throws early on a bad URL
const csp = buildCsp(DEV_URL === undefined ? {} : { devServer: DEV_URL });
const rendererDir = join(import.meta.dirname, "..", "renderer");

let station: Station | undefined;

function isTrusted(url: string | undefined): boolean {
  return isTrustedUrl(url, { scheme: SCHEME, host: "app" }, DEV_URL);
}

function assertTrusted(event: IpcMainInvokeEvent): void {
  if (!isTrusted(event.senderFrame?.url)) throw new Error("IPC call from an untrusted frame");
}

/** Serves `out/renderer` under the app origin, refusing paths outside it, with the CSP header. */
function registerAppProtocol(): void {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return new Response("not found", { status: 404 });
    const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const file = resolve(rendererDir, `.${relative}`);
    if (!file.startsWith(rendererDir + sep)) return new Response("forbidden", { status: 403 });
    const upstream = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(upstream.headers);
    headers.set("Content-Security-Policy", csp);
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(upstream.body, { status: upstream.status, headers });
  });
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  // Only the dev server needs its responses rewritten (it does not send the CSP); a built app sets it in the protocol handler.
  if (DEV_URL === undefined) return;
  const policy: HeaderPolicy = { devServerUrl: DEV_URL, csp };
  ses.webRequest.onHeadersReceived({ urls: headerUrlFilter(policy) }, (details, callback) => {
    callback({ responseHeaders: rewriteHeaders(details.url, details.responseHeaders, policy) });
  });
}

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isTrusted(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: "Servision Station",
    // --paper from style.css, so the window does not flash the other theme before the page paints.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0D1118" : "#F5F7FA",
    webPreferences: {
      preload: join(import.meta.dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  void window.loadURL(DEV_URL ?? `${APP_ORIGIN}/index.html`);
}

async function start(): Promise<void> {
  station = await Station.open({
    userDataPath: app.getPath("userData"),
    config: { apiBase },
    box: safeStorage,
    log: (line) => console.log(`[station] ${line}`),
  });
  const status = station.status();
  console.log(`[station] userData ${status.userDataPath}`);
  console.log(`[station] till key: ${status.key.state}${status.key.state === "ready" ? ` (${status.key.fingerprint})${status.key.warning === undefined ? "" : ` WARNING ${status.key.warning}`}` : ` - ${status.key.message}`}`);
  console.log(`[station] journal: ${status.journal.state === "ready" ? `${status.journal.count} entries, broken at ${String(status.journal.brokenAt)}` : status.journal.message}`);
  console.log(`[station] API ${apiBase} (main process only)`);
  console.log(`[station] pairing: ${status.pairing.state === "paired" ? `${status.pairing.stationName} at venue ${status.pairing.venueId}` : status.pairing.notice === null ? "not paired" : `not paired (${status.pairing.notice.kind})`}`);
  console.log(`[station] CSP ${csp}`);

  if (DEV_URL === undefined) registerAppProtocol();
  hardenSession();
  registerIpc();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

function registerIpc(): void {
  ipcMain.handle(IPC_CHANNELS.status, (event): StationStatus => {
    assertTrusted(event);
    return station!.status();
  });
  ipcMain.handle(IPC_CHANNELS.floor, (event): FloorSnapshot => {
    assertTrusted(event);
    return station!.floor();
  });
  ipcMain.handle(IPC_CHANNELS.pair, (event, arg: unknown): Promise<PairResult> | PairResult => {
    assertTrusted(event);
    const request = arg as { code?: unknown; name?: unknown } | null;
    if (typeof request !== "object" || request === null || typeof request.code !== "string" || typeof request.name !== "string") {
      return { ok: false, reason: "invalid_code", message: "bad request" };
    }
    return station!.pair({ code: request.code, name: request.name });
  });
  ipcMain.handle(IPC_CHANNELS.unpair, (event): Promise<UnpairResult> => {
    assertTrusted(event);
    return station!.unpair();
  });
  // Changes are pushed to every window whose frame is the app; the events carry no token.
  station!.subscribe((change: StationEvent) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && isTrusted(window.webContents.getURL())) window.webContents.send(IPC_CHANNELS.event, change);
    }
  });
  ipcMain.handle(IPC_CHANNELS.printTestReceipt, (event, arg: unknown): PrintResult => {
    assertTrusted(event);
    if (typeof arg !== "object" || arg === null || typeof (arg as { copy?: unknown }).copy !== "boolean") {
      return { ok: false, message: "bad request" };
    }
    return station!.printTestReceipt((arg as { copy: boolean }).copy);
  });
}

if (!app.requestSingleInstanceLock()) {
  // Two stations on one journal would be a fiscal hazard.
  app.quit();
} else {
  app.on("second-instance", () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window !== undefined) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  app.whenReady().then(start).catch((error: unknown) => {
    // Nothing above should throw (key and journal problems are reported in the window), but a
    // windowless app that never exits is worse than a dialog.
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error(`[station] startup failed: ${message}`);
    dialog.showErrorBox("Servision Station could not start", message);
    app.exit(1);
  });

  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => station?.close());
}
