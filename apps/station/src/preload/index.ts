import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  IPC_CHANNELS,
  type FloorSnapshot,
  type PairResult,
  type PrintResult,
  type StationBridge,
  type StationEvent,
  type StationStatus,
  type UnpairResult,
} from "../shared/ipc.ts";

/**
 * The only door between the renderer and the main process: a few named calls and one event subscription, no
 * generic `invoke`, no Node, no key material, no station token (the main process never sends it). Runs
 * sandboxed, so it may import only `electron` and local code.
 */
const bridge: StationBridge = {
  getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.status) as Promise<StationStatus>,
  getFloor: () => ipcRenderer.invoke(IPC_CHANNELS.floor) as Promise<FloorSnapshot>,
  pair: (request) => ipcRenderer.invoke(IPC_CHANNELS.pair, { code: String(request.code), name: String(request.name) }) as Promise<PairResult>,
  unpair: () => ipcRenderer.invoke(IPC_CHANNELS.unpair) as Promise<UnpairResult>,
  onEvent: (listener) => {
    // The Electron event object is not handed on; only the payload is.
    const handler = (_event: IpcRendererEvent, change: StationEvent): void => listener(change);
    ipcRenderer.on(IPC_CHANNELS.event, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.event, handler);
    };
  },
  printTestReceipt: (options) =>
    ipcRenderer.invoke(IPC_CHANNELS.printTestReceipt, { copy: options.copy === true }) as Promise<PrintResult>,
};

contextBridge.exposeInMainWorld("station", bridge);
