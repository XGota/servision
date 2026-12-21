import { isAbsolute, relative, resolve } from "node:path";

/** localhost, *.localhost, 127.0.0.0/8 and ::1: hosts that cannot be somebody else's server. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;
  const octets = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return octets !== null && octets[1] === "127" && octets.slice(1).every((o) => Number(o) <= 255);
}

/**
 * The generator signs in as an admin and creates accounts, so it only talks to a local backend unless the caller
 * says `--allow-remote`, and then only over https. Returns the URL without trailing slashes.
 */
export function checkApiUrl(raw: string, allowRemote: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`--api is not a URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`--api must be an http or https URL, not ${url.protocol}`);
  }
  if (!isLocalHost(url.hostname)) {
    if (!allowRemote) {
      throw new Error(
        `refusing to run against ${url.host}: this tool creates venues, accounts and orders, and is for a local dev backend ` +
          `(localhost, *.localhost, 127.0.0.0/8, ::1). Pass --allow-remote to use another host (https only).`,
      );
    }
    if (url.protocol !== "https:") {
      throw new Error(`--allow-remote needs an https URL (admin credentials and tokens would cross the network in clear): ${raw}`);
    }
  }
  return raw.replace(/\/+$/, "");
}

/** True when `dir` is `base` or below it (the default out directory is git-ignored; others are not). */
export function isInside(dir: string, base: string): boolean {
  const rel = relative(resolve(base), resolve(dir));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
