import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import type { VenueEvent } from "@servision/api-client";
import { useLiveStore } from "./live/LiveProvider.tsx";

export type RemoteStatus = "loading" | "ready" | "error";

export interface Remote<T> {
  status: RemoteStatus;
  /** Set once the first load succeeded. */
  data: T | undefined;
  /** The last reload failed, so `data` may be out of date. */
  stale: boolean;
  /** Pull-to-refresh in progress. */
  refreshing: boolean;
  /** Silent reload (no spinner). */
  reload: () => Promise<void>;
  /** Pull-to-refresh. */
  refresh: () => Promise<void>;
  /** From the error state: back to the spinner and load again. */
  retry: () => Promise<void>;
}

/**
 * One REST read for a screen: loads when the screen first gains focus, reloads silently on every later focus
 * (so Today and Alerts are never old when you come back), and keeps the last data when a reload fails.
 * Answers that arrive out of order are dropped. `load` may change between renders; the latest is used.
 */
export function useRemote<T>(load: () => Promise<T>): Remote<T> {
  const loadRef = useRef(load);
  loadRef.current = load;
  const [state, setState] = useState<Pick<Remote<T>, "status" | "data" | "stale" | "refreshing">>({
    status: "loading",
    data: undefined,
    stale: false,
    refreshing: false,
  });
  const latest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (mode: "initial" | "silent" | "refresh") => {
    const mine = ++latest.current;
    if (mode === "refresh") setState((s) => ({ ...s, refreshing: true }));
    else if (mode === "initial") setState((s) => (s.status === "error" ? { ...s, status: "loading" } : s));
    try {
      const data = await loadRef.current();
      if (!mounted.current || mine !== latest.current) return;
      setState({ status: "ready", data, stale: false, refreshing: false });
    } catch {
      if (!mounted.current || mine !== latest.current) return;
      setState((s) =>
        s.status === "ready"
          ? { ...s, stale: true, refreshing: false }
          : { status: "error", data: undefined, stale: false, refreshing: false },
      );
    }
  }, []);

  const reload = useCallback(() => run("silent"), [run]);
  const refresh = useCallback(() => run("refresh"), [run]);
  const retry = useCallback(() => run("initial"), [run]);
  useFocusEffect(
    useCallback(() => {
      void run("silent");
    }, [run]),
  );
  return { ...state, reload, refresh, retry };
}

/** Quiet period after the last event before the screens reload (a burst of events is one reload). */
export const REFRESH_DEBOUNCE_MS = 750;

/** Calls `reload` shortly after a venue feed event of one of `types` arrives (debounced). */
export function useReloadOnVenueEvents(types: readonly VenueEvent["type"][], reload: () => unknown): void {
  const store = useLiveStore();
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const key = types.join(",");
  useEffect(() => {
    const wanted = key.split(",");
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = store.subscribeEvents((event) => {
      if (!wanted.includes(event.type)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void reloadRef.current();
      }, REFRESH_DEBOUNCE_MS);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [store, key]);
}

/**
 * Calls `reload` when the venue socket is open again after it was down. The feed has no replay, so events that
 * came while it was down are lost; the store reloads its own data on reconnect, and this does the same for the
 * screens that read over REST (Today, Alerts). The first connection is not a reconnect: a screen loads on focus.
 * A screen that sees an outage before the socket was ever open (opened when the store already reports it offline,
 * or still mounted when the grace period ends) has missed the feed too, and its focus load may have failed or be
 * old, so the first open after that reloads once as well.
 */
export function useReloadOnReconnect(reload: () => unknown): void {
  const store = useLiveStore();
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    let wasOpen = store.getState().connection === "open";
    let missedFeed = store.getState().offline;
    return store.subscribe(() => {
      const { connection } = store.getState();
      if (connection === "open") {
        if (missedFeed) void reloadRef.current();
        wasOpen = true;
        missedFeed = false;
      } else if (wasOpen || store.getState().offline) {
        // Also the flip to offline at the end of the grace period, while this screen is already mounted.
        missedFeed = true;
      }
    });
  }, [store]);
}
