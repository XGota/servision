/**
 * The API base URL for a production build, checked: https, or plain http only for a loopback host (`localhost`,
 * 127.0.0.0/8, `::1`). Returns it unchanged. Throws `Error` when it is unset, not a URL or plain http elsewhere, so
 * `vite build` fails instead of shipping a page that every guest sees as a network error.
 */
export function checkProductionApiUrl(value: string | undefined): string {
  const raw = value?.trim();
  if (!raw) throw new Error("VITE_API_URL is required for a production build (an https URL, for example https://api.example.test)");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`VITE_API_URL is not a URL: ${JSON.stringify(raw)}`);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return raw;
  throw new Error(`VITE_API_URL must be https (plain http only for localhost), got ${url.origin}`);
}
