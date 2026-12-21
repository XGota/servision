import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { client, openFeed } from "../api.ts";
import { VenueStore, type LiveState } from "./VenueStore.ts";

const StoreContext = createContext<VenueStore | null>(null);

/**
 * Owns the app's one venue store (one socket for both tabs): starts it on mount, stops it on unmount.
 * The store is bound to one venue and one acting user, so mount it with a `key` that changes with either.
 */
export function LiveProvider({ venueId, staffId, children }: { venueId: string; staffId: string; children: ReactNode }) {
  const [store] = useState(
    () => new VenueStore({ client, subscribe: (handlers) => openFeed(venueId, handlers), venueId, staffId }),
  );
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useLiveStore(): VenueStore {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useLiveStore needs a <LiveProvider>");
  return store;
}

/** The current live state; re-renders on every change. */
export function useLive(): LiveState {
  const store = useLiveStore();
  return useSyncExternalStore(store.subscribe, store.getState);
}
