/**
 * Response-header rewriting for the renderer's session. Only `electron-vite dev` needs it: the Vite dev server
 * does not send our Content-Security-Policy, so it is added here. A built app sets the CSP in its protocol
 * handler, and the renderer never talks to the backend (the main process does), so there is no CORS to fix up.
 * One `onHeadersReceived` listener only; Electron keeps the last one registered.
 */

export type ResponseHeaders = Record<string, string[]>;

export interface HeaderPolicy {
  /** The Vite dev server's URL, whose responses get the CSP header. */
  devServerUrl: string;
  csp: string;
}

/** URL patterns the listener must be registered for. */
export function headerUrlFilter(policy: HeaderPolicy): string[] {
  return [`${new URL(policy.devServerUrl).origin}/*`];
}

/** Replaces (case-insensitively) one header, keeping the rest. */
function withHeader(headers: ResponseHeaders, name: string, value: string): ResponseHeaders {
  const kept = Object.fromEntries(Object.entries(headers).filter(([key]) => key.toLowerCase() !== name.toLowerCase()));
  return { ...kept, [name]: [value] };
}

/** The headers to hand back for a response from `url`: the dev server's get the CSP, anything else is unchanged. */
export function rewriteHeaders(url: string, headers: ResponseHeaders | undefined, policy: HeaderPolicy): ResponseHeaders {
  const current = headers ?? {};
  return new URL(url).origin === new URL(policy.devServerUrl).origin ? withHeader(current, "Content-Security-Policy", policy.csp) : current;
}
