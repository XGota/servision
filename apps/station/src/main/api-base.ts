export interface ApiBaseOptions {
  /** `app.isPackaged`. A packaged app must not send the station token over plain http to another machine. */
  isPackaged?: boolean;
}

/** True for `localhost`, 127.0.0.0/8 and `::1`: addresses that never leave this machine. Subdomains such as `app.localhost` are not accepted: only the exact name is. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * `SERVISION_API_URL`, checked: an http(s) URL, returned without trailing slashes. Throws `TypeError` otherwise.
 * When packaged, plain `http:` is refused unless the host is loopback, because the token and the pairing code go over it.
 */
export function checkApiBase(apiBase: string, options: ApiBaseOptions = {}): string {
  let url: URL;
  try {
    url = new URL(apiBase);
  } catch {
    throw new TypeError(`SERVISION_API_URL is not a URL: ${JSON.stringify(apiBase)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError(`SERVISION_API_URL must be http(s), got ${url.protocol}`);
  }
  if (options.isPackaged === true && url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    throw new TypeError(`SERVISION_API_URL must be https in a packaged app (plain http is allowed only for localhost), got ${url.origin}`);
  }
  return apiBase.replace(/\/+$/, "");
}
