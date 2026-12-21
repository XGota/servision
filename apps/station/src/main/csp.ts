/**
 * The Content-Security-Policy of the renderer. The renderer makes no network connections at all: the main
 * process talks to the backend (REST and WebSocket) and hands the renderer typed IPC events, so `connect-src`
 * is `'none'`. Nothing remote is loaded as a script, style, image or font either.
 */

export interface CspOptions {
  /** `electron-vite dev` only: the Vite dev server's origin. It needs inline scripts (React refresh) and a WebSocket (HMR). */
  devServer?: string;
}

export function buildCsp(options: CspOptions = {}): string {
  const dev = options.devServer === undefined ? undefined : new URL(options.devServer);
  const self = dev === undefined ? ["'self'"] : ["'self'", "'unsafe-inline'"];
  const connect = dev === undefined ? ["'none'"] : [dev.origin, `ws://${dev.host}`];
  return [
    "default-src 'none'",
    `script-src ${self.join(" ")}`,
    `style-src ${self.join(" ")}`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");
}
