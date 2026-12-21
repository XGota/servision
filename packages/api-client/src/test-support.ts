import type { FetchLike } from "./client.ts";

/** Test helpers: a scripted `fetch` that records what the client sent. Not exported from the package. */

export interface Sent {
  url: string;
  method: string | undefined;
  body: string | undefined;
  headers: Record<string, string>;
}

export interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Answers every request with `reply` (or the next of several, the last one repeating). */
export function scripted(...replies: Reply[]): { fetch: FetchLike; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchLike = async (url, init) => {
    sent.push({ url, method: init?.method, body: init?.body, headers: init?.headers ?? {} });
    const reply = replies[Math.min(sent.length, replies.length) - 1] ?? { status: 200 };
    return {
      status: reply.status,
      headers: { get: (name) => reply.headers?.[name] ?? null },
      json: async () => {
        if (reply.body === undefined) throw new SyntaxError("empty body");
        return reply.body;
      },
    };
  };
  return { fetch, sent };
}
