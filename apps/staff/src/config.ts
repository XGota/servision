import { Platform } from "react-native";

/**
 * The API base URL, checked like `checkApiBase` in the station app. A release (non-`__DEV__`) bundle needs an https
 * `EXPO_PUBLIC_API_URL`: PINs, passwords and tokens go over it, and an emulator address is useless on a device. Throws
 * `TypeError` when it is missing, not a URL or not https. In development an unset value falls back to the host's
 * loopback and plain http is allowed.
 */
export function resolveApiUrl(raw: string | undefined, dev: boolean, os: string): string {
  const value = raw?.trim();
  if (!value) {
    if (!dev) throw new TypeError("EXPO_PUBLIC_API_URL is required in a release build and must be https");
    // The emulator reaches the host's loopback at 10.0.2.2; the iOS simulator shares the host network.
    return os === "android" ? "http://10.0.2.2:8080" : "http://127.0.0.1:8080";
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`EXPO_PUBLIC_API_URL is not a URL: ${JSON.stringify(value)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError(`EXPO_PUBLIC_API_URL must be http(s), got ${url.protocol}`);
  }
  if (!dev && url.protocol !== "https:") {
    throw new TypeError(`EXPO_PUBLIC_API_URL must be https in a release build, got ${url.origin}`);
  }
  return value.replace(/\/+$/, "");
}

/**
 * Demo build: `EXPO_PUBLIC_DEMO=1` swaps the backend for an in-memory venue (`src/demo/`), so the app can be clicked
 * through with no server. Like the other `EXPO_PUBLIC_*` values it is inlined when Metro bundles.
 */
export const DEMO: boolean = process.env.EXPO_PUBLIC_DEMO === "1";

/** Override with EXPO_PUBLIC_API_URL (for example a LAN address when testing on a device). The demo build needs none. */
export const API_URL: string = DEMO
  ? "http://127.0.0.1:8080"
  : resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__, Platform.OS);

/** UI language: Albanian by default, English with EXPO_PUBLIC_LANG=en. */
export const LANG: "sq" | "en" = process.env.EXPO_PUBLIC_LANG === "en" ? "en" : "sq";
