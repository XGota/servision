/**
 * Idempotency keys for the guest writes. A retry of one cart (or one tap on Call or Bill) must carry the key of the
 * first attempt, so the backend applies it once; the next request after a success gets a new key.
 */

/** An RFC 4122 UUID v4, lower case. `crypto.randomUUID` needs a secure context, and the page may be opened over plain http on a LAN. */
export function newKey(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (typeof c?.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

interface Pending {
  key: string;
  /** What the request said (the cart); another request needs another key. */
  signature: string;
}

/**
 * One slot per kind of write (order, call, bill). A pending key has no age limit: the server replays the original for
 * 24 hours whenever the retry comes, and a fresh key after a lost reply would be a second order. The slot lives in the
 * page only, so a reload starts clean and nothing outlives the server's window.
 */
export class KeyBook {
  private readonly pending = new Map<string, Pending>();

  /** The key for this attempt: the pending one if the same request is being retried, else a fresh one. */
  begin(slot: string, signature = ""): string {
    const current = this.pending.get(slot);
    if (current && current.signature === signature) return current.key;
    const key = newKey();
    this.pending.set(slot, { key, signature });
    return key;
  }

  /** The request is settled (it went through, or the server refused the key): the next one is a new request. */
  succeeded(slot: string): void {
    this.pending.delete(slot);
  }
}
