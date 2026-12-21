/** Pulls the QR token out of `/t/{qrToken}`; null for any other path. No router library needed. */
export function parseTableToken(pathname: string): string | null {
  const match = /^\/t\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
