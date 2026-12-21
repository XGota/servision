import * as SecureStore from "expo-secure-store";
import { VARIANT } from "../variant.ts";

/**
 * Where the session survives a restart. A small abstraction over `expo-secure-store` so tests can pass an
 * in-memory one. Values are short strings (the bearer token, the chosen venue id).
 */
export interface SessionStorage {
  get(key: StorageKey): Promise<string | null>;
  set(key: StorageKey, value: string): Promise<void>;
  remove(key: StorageKey): Promise<void>;
}

export type StorageKey = "token" | "venueId";

/** The Ops app keeps its own key names, so even a shared keychain group could never hand one app the other's token. */
const PREFIX = VARIANT === "ops" ? "servision.ops.session." : "servision.session.";

/** Keychain on iOS, Keystore-backed preferences on Android. */
export const secureStorage: SessionStorage = {
  get: (key) => SecureStore.getItemAsync(PREFIX + key),
  set: (key, value) => SecureStore.setItemAsync(PREFIX + key, value),
  remove: (key) => SecureStore.deleteItemAsync(PREFIX + key),
};

/** A map in memory, for tests. */
export function memoryStorage(initial: Partial<Record<StorageKey, string>> = {}): SessionStorage & {
  readonly values: Map<StorageKey, string>;
} {
  const values = new Map<StorageKey, string>(Object.entries(initial) as [StorageKey, string][]);
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value);
    },
    remove: async (key) => {
      values.delete(key);
    },
  };
}
