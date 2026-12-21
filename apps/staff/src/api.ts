import { createClient, subscribeVenue, type Client, type VenueHandlers } from "@servision/api-client";
import { API_URL, DEMO } from "./config.ts";
import { createDemoBackend } from "./demo/backend.ts";

/**
 * The session token lives here for the client and the socket to read; the AuthProvider owns it (it sets it
 * after a sign-in or a restore and clears it on sign-out) and keeps the persistent copy in secure storage.
 */
let token: string | null = null;
let unauthorizedHandler: (() => void) | null = null;
let forbiddenHandler: (() => void) | null = null;
let feedEndedHandler: (() => void) | null = null;

export function setSessionToken(next: string | null): void {
  token = next;
}

/** Called when a request learns the session is over (401). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/** Called when a request is answered 403: the session stands but may have lost the venue (see AuthProvider). */
export function setForbiddenHandler(handler: (() => void) | null): void {
  forbiddenHandler = handler;
}

/**
 * Called when the venue socket is ended by the server (`auth.ended`, or `auth.failed` unauthorized). Apart from
 * REST this can mean only that the access to this venue is gone, not the whole session; the AuthProvider checks.
 * Without a handler it is treated as a 401.
 */
export function setFeedEndedHandler(handler: (() => void) | null): void {
  feedEndedHandler = handler;
}

const getToken = () => token;
const onUnauthorized = () => unauthorizedHandler?.();
const onForbidden = () => forbiddenHandler?.();
const onFeedEnded = () => (feedEndedHandler ?? unauthorizedHandler)?.();

/** In the demo build (`EXPO_PUBLIC_DEMO=1`) an in-memory venue stands in for the backend; see `demo/`. */
const demo = DEMO ? createDemoBackend({ getToken, onUnauthorized }) : null;

/** The app's single backend client. Tests mock this module. */
export const client: Client = demo ? demo.client : createClient({ baseUrl: API_URL, getToken, onUnauthorized, onForbidden });

/** Follows the venue's WebSocket feed (React Native's global `WebSocket`); returns the unsubscribe function. */
export function openFeed(venueId: string, handlers: VenueHandlers): () => void {
  if (demo) return demo.openFeed(venueId, handlers);
  return subscribeVenue(venueId, handlers, { baseUrl: API_URL, getToken, onUnauthorized: onFeedEnded });
}
