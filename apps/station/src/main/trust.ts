/**
 * Which pages may talk to the main process. Compared by origin, never by string prefix: `startsWith` would trust
 * `http://localhost:5199.evil.com/`.
 */

/** The renderer dev server's URL: only honoured in an unpackaged app (`electron-vite dev` sets it). */
export function devServerUrl(env: string | undefined, isPackaged: boolean): string | undefined {
  if (isPackaged || env === undefined || env === "") return undefined;
  return env;
}

/** True if `url` is a page of the app (`<scheme>://<host>/...`) or of the dev server (same origin). */
export function isTrustedUrl(url: string | undefined, app: { scheme: string; host: string }, devUrl: string | undefined): boolean {
  if (url === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === `${app.scheme}:` && parsed.host === app.host && parsed.username === "" && parsed.password === "") return true;
  if (devUrl === undefined) return false;
  const dev = new URL(devUrl);
  return parsed.origin !== "null" && parsed.origin === dev.origin;
}
