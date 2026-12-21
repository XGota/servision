import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LoginFailureReason, LoginResult, Me, Membership, Role } from "@servision/api-client";
import {
  client,
  setFeedEndedHandler,
  setForbiddenHandler,
  setSessionToken,
  setUnauthorizedHandler,
} from "../api.ts";
import { VARIANT } from "../variant.ts";
import { secureStorage, type SessionStorage } from "./storage.ts";

/** The venue the app works in: a staff session's own, or the membership an owner picked. */
export interface ActiveVenue {
  id: string;
  name: string;
  role: Role;
}

export type SignedOutNotice = "session_ended";

/** Shown after the access to a venue was taken away while the user stays signed in (other venues remain). */
export interface VenueLostNotice {
  venueName: string;
}

export type AuthState =
  | { status: "restoring" }
  /** A stored token could not be checked (no network): kept, and the user can retry. */
  | { status: "restore_failed" }
  | { status: "signed_out"; notice: SignedOutNotice | null }
  /**
   * `venue` is null until an owner with several memberships picks one (or when there is none at all).
   * `notice` is set when the access to a venue ended while signed in; it stays until dismissed.
   */
  | { status: "signed_in"; me: Me; venue: ActiveVenue | null; notice: VenueLostNotice | null };

export interface SignInFailure {
  /** `not_admin`: the server accepted the login but the session is not an admin session (Ops refuses it). */
  reason: LoginFailureReason | "not_admin";
  retryAfterSeconds?: number;
}

export interface AuthApi {
  state: AuthState;
  /** Resolves to null on success (the state is then `signed_in`), else why not. */
  signInOwner(email: string, password: string): Promise<SignInFailure | null>;
  signInStaff(venueCode: string, pin: string): Promise<SignInFailure | null>;
  /** Servision Ops: e-mail, password and the 6-digit TOTP code. Refuses a session that is not an admin session. */
  signInAdmin(email: string, password: string, totp: string): Promise<SignInFailure | null>;
  signOut(): Promise<void>;
  /** Picks the venue an owner works in (null goes back to the picker). */
  selectVenue(venueId: string | null): Promise<void>;
  /** Hides the "access to a venue ended" notice. */
  dismissNotice(): void;
  /** Checks the stored token again after `restore_failed`. */
  retryRestore(): void;
}

const AuthContext = createContext<AuthApi | null>(null);

export function isManagerRole(role: Role | null | undefined): boolean {
  return role === "owner" || role === "manager";
}

export function isOwnerRole(role: Role | null | undefined): boolean {
  return role === "owner";
}

function membershipFor(me: Me, venueId: string | null): Membership | undefined {
  return venueId === null ? undefined : me.memberships.find((m) => m.venueId === venueId);
}

function activeVenue(me: Me, venueId: string | null): ActiveVenue | null {
  const membership = membershipFor(me, venueId);
  return membership ? { id: membership.venueId, name: membership.venueName, role: membership.role } : null;
}

/**
 * Which venue a fresh session works in: a staff session has one; an owner with one membership works there;
 * with several, the one chosen last time if it is still theirs, otherwise none yet (the picker asks).
 */
function initialVenueId(me: Me, saved: string | null): string | null {
  if (me.session.venueId) return me.session.venueId;
  if (me.memberships.length === 1) return me.memberships[0]!.venueId;
  return saved !== null && membershipFor(me, saved) ? saved : null;
}

function withoutToken(login: Me & { token?: string }): Me {
  return { session: login.session, user: login.user, memberships: login.memberships, sections: login.sections };
}

/**
 * Owns the session: restores it on launch (`GET /api/me` with the stored token), signs in and out, and sends the
 * app back to sign-in when any request or the socket learns the session is over. The token lives in secure
 * storage and, for the client and the socket, in `api.ts`.
 */
export function AuthProvider({ children, storage = secureStorage }: { children: ReactNode; storage?: SessionStorage }) {
  const [state, setState] = useState<AuthState>({ status: "restoring" });
  /** The token in force; null when signed out. Read by the 401 handler, which must not act twice. */
  const tokenRef = useRef<string | null>(null);
  /** The latest state, for the handlers that run outside a render. */
  const stateRef = useRef<AuthState>(state);
  stateRef.current = state;

  const clearSession = useCallback(
    (notice: SignedOutNotice | null) => {
      tokenRef.current = null;
      setSessionToken(null);
      setState({ status: "signed_out", notice });
      // Failing to wipe storage cannot be helped here; the token is revoked or expired anyway.
      void Promise.all([storage.remove("token"), storage.remove("venueId")]).catch(() => {});
    },
    [storage],
  );

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (tokenRef.current !== null) clearSession("session_ended");
    });
    return () => setUnauthorizedHandler(null);
  }, [clearSession]);

  /**
   * A 403 on a request, or the server ending the venue socket, may mean that the access to the current venue is
   * gone. For a user session (an owner or manager signed in with e-mail, possibly of several venues) that must not
   * end the whole session: ask `/api/me`; if the venue has left the memberships, drop it and go back to the picker
   * (or to the only venue left) with a notice. A staff or station session has one venue and is signed out, as
   * is any session `/api/me` cannot confirm. A bare 403 changes nothing when the venue is still a membership
   * (a manager may be refused one action) or `/api/me` is unreachable.
   */
  const checking = useRef(false);
  /**
   * The venue socket was ended while a check was in flight, with the session and venue it belonged to. The running
   * check decides for it when it is about the same venue; otherwise it re-checks in its `finally` (see below).
   */
  const feedEndedDuringCheck = useRef<{ token: string; venueId: string } | null>(null);
  const checkVenueAccess = useCallback(
    async (cause: "forbidden" | "feed_ended"): Promise<void> => {
      const token = tokenRef.current;
      if (token === null) return;
      const end = (feedEnded: boolean) => {
        if (feedEnded) clearSession("session_ended");
      };
      const current = stateRef.current;
      if (current.status !== "signed_in" || !current.venue || current.me.session.kind !== "user") {
        return end(cause === "feed_ended");
      }
      if (checking.current) {
        // A socket end is not repeated by the server: remember it, the check in flight settles it in its `finally`.
        if (cause === "feed_ended") feedEndedDuringCheck.current = { token, venueId: current.venue.id };
        return;
      }
      checking.current = true;
      feedEndedDuringCheck.current = null;
      const lost = current.venue;
      /** Whether the socket end seen meanwhile was this session's feed of the venue being checked. */
      const pending = () => feedEndedDuringCheck.current; // a function: it changes while the check awaits
      const endedHere = () => {
        const ended = pending();
        return ended !== null && ended.token === token && ended.venueId === lost.id;
      };
      try {
        const fresh = await client.me();
        if (tokenRef.current !== token) return;
        // The venue is still a membership: a 403 changes nothing, but a socket end (then or meanwhile) means the
        // server closed this session's feed for another reason, so the session goes.
        if (fresh.memberships.some((m) => m.venueId === lost.id)) {
          return end(cause === "feed_ended" || endedHere());
        }
        setState((now) => {
          if (now.status !== "signed_in") return now;
          // Moved on to another venue meanwhile: only the memberships change.
          if (now.venue && now.venue.id !== lost.id) return { ...now, me: fresh };
          const only = fresh.memberships.length === 1 ? fresh.memberships[0]!.venueId : null;
          return { status: "signed_in", me: fresh, venue: activeVenue(fresh, only), notice: { venueName: lost.name } };
        });
        void storage.remove("venueId").catch(() => {});
      } catch {
        // A 401 has signed out already (the client's handler); anything else leaves the user where they are,
        // unless the socket was ended (now or meanwhile): that cannot be confirmed, so the session goes.
        if (tokenRef.current === token) end(cause === "feed_ended" || endedHere());
      } finally {
        checking.current = false;
        const ended = pending();
        const settled = endedHere();
        feedEndedDuringCheck.current = null;
        // A socket end this check did not settle (it was for another venue, the user having switched meanwhile, or
        // the check gave up because the session changed) must not be lost: the server does not repeat it and that
        // feed stays stopped. Check again, for the venue it belongs to, unless signed out or moved on since.
        // Not a loop: the new check only repeats for a further socket end that arrives while it runs.
        if (ended !== null && tokenRef.current === ended.token && !settled) {
          const now = stateRef.current;
          if (now.status === "signed_in" && now.venue?.id === ended.venueId) void checkVenueAccess("feed_ended");
        }
      }
    },
    [storage, clearSession],
  );

  useEffect(() => {
    setForbiddenHandler(() => void checkVenueAccess("forbidden"));
    setFeedEndedHandler(() => void checkVenueAccess("feed_ended"));
    return () => {
      setForbiddenHandler(null);
      setFeedEndedHandler(null);
    };
  }, [checkVenueAccess]);

  const [restoreRun, setRestoreRun] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let stored: string | null = null;
      let savedVenue: string | null = null;
      try {
        stored = await storage.get("token");
        savedVenue = await storage.get("venueId");
      } catch {
        // An unreadable keychain is the same as no session.
      }
      if (cancelled) return;
      if (!stored) {
        setState({ status: "signed_out", notice: null });
        return;
      }
      tokenRef.current = stored;
      setSessionToken(stored);
      try {
        const me = await client.me();
        if (cancelled || tokenRef.current !== stored) return;
        if (VARIANT === "ops" && !me.session.admin) {
          // Ops is for admin sessions only; whatever this token is, it does not belong here.
          void client.logout().catch(() => {});
          clearSession(null);
          return;
        }
        setState({ status: "signed_in", me, venue: activeVenue(me, initialVenueId(me, savedVenue)), notice: null });
      } catch (error) {
        if (cancelled || tokenRef.current !== stored) return;
        const kind = (error as { kind?: string }).kind;
        if (kind === "unauthorized") {
          clearSession("session_ended"); // the client's handler has done this already when it was wired
        } else {
          // Offline or a server fault: keep the token, do not sign the person out for that.
          setState({ status: "restore_failed" });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storage, clearSession, restoreRun]);

  const finishSignIn = useCallback(
    async (result: LoginResult): Promise<SignInFailure | null> => {
      if (!result.ok) {
        return result.retryAfterSeconds === undefined
          ? { reason: result.reason }
          : { reason: result.reason, retryAfterSeconds: result.retryAfterSeconds };
      }
      const { token } = result.login;
      const me = withoutToken(result.login);
      tokenRef.current = token;
      setSessionToken(token);
      let savedVenue: string | null = null;
      try {
        await storage.set("token", token);
        savedVenue = await storage.get("venueId");
      } catch {
        // Not persisted: the session works until the app is closed.
      }
      setState({ status: "signed_in", me, venue: activeVenue(me, initialVenueId(me, savedVenue)), notice: null });
      return null;
    },
    [storage],
  );

  const signInOwner = useCallback(
    async (email: string, password: string) => finishSignIn(await client.loginOwner({ email: email.trim(), password })),
    [finishSignIn],
  );

  const signInStaff = useCallback(
    async (venueCode: string, pin: string) =>
      finishSignIn(await client.loginStaff({ venueCode: venueCode.trim(), pin })),
    [finishSignIn],
  );

  const signInAdmin = useCallback(
    async (email: string, password: string, totp: string): Promise<SignInFailure | null> => {
      const result = await client.loginAdmin({ email: email.trim(), password, totp: totp.trim() });
      if (result.ok && !result.login.session.admin) {
        // Should not happen: only `/api/auth/admin` is called. Do not keep the session; revoke it.
        setSessionToken(result.login.token);
        const revoking = client.logout();
        setSessionToken(null);
        await revoking.catch(() => {});
        return { reason: "not_admin" };
      }
      return finishSignIn(result);
    },
    [finishSignIn],
  );

  const signOut = useCallback(async () => {
    // `logout()` reads the token before its first await, so clearing right after is safe: the screen
    // changes at once and the request still carries the token.
    const revoking = client.logout();
    clearSession(null);
    await revoking.catch(() => {});
  }, [clearSession]);

  const selectVenue = useCallback(
    async (venueId: string | null) => {
      setState((current) =>
        current.status === "signed_in" ? { ...current, venue: activeVenue(current.me, venueId), notice: null } : current,
      );
      try {
        if (venueId === null) await storage.remove("venueId");
        else await storage.set("venueId", venueId);
      } catch {
        // The choice only fails to survive a restart.
      }
    },
    [storage],
  );

  const dismissNotice = useCallback(() => {
    setState((current) => (current.status === "signed_in" ? { ...current, notice: null } : current));
  }, []);

  const retryRestore = useCallback(() => {
    setState({ status: "restoring" });
    setRestoreRun((n) => n + 1);
  }, []);

  const api = useMemo<AuthApi>(
    () => ({ state, signInOwner, signInStaff, signInAdmin, signOut, selectVenue, dismissNotice, retryRestore }),
    [state, signInOwner, signInStaff, signInAdmin, signOut, selectVenue, dismissNotice, retryRestore],
  );
  return <AuthContext.Provider value={api}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthApi {
  const api = useContext(AuthContext);
  if (!api) throw new Error("useAuth needs an <AuthProvider>");
  return api;
}

/** The signed-in session with its venue; throws outside the signed-in app (use under the root gate). */
export function useSession(): { me: Me; venue: ActiveVenue; userId: string } {
  const { state } = useAuth();
  if (state.status !== "signed_in" || !state.venue || !state.me.user) {
    throw new Error("useSession needs a signed-in user with a venue");
  }
  return { me: state.me, venue: state.venue, userId: state.me.user.id };
}
