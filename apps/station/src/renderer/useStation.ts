import { useCallback, useEffect, useRef, useState } from "react";
import type { FloorSnapshot, StationStatus } from "../shared/ipc.ts";

export interface StationState {
  status: StationStatus | null;
  floor: FloorSnapshot | null;
  /** The main process did not answer. */
  error: string | null;
  /** Reads the status again (after a print changed the journal). */
  refresh(): void;
}

/**
 * What the main process tells the renderer: the status (key, journal, pairing, feed) and the floor. The main
 * process owns the token, the REST calls and the WebSocket; this only reads its snapshots and listens to its events.
 */
export function useStation(): StationState {
  const [status, setStatus] = useState<StationStatus | null>(null);
  const [floor, setFloor] = useState<FloorSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An event that arrives while the first snapshot is in flight is newer than that snapshot.
  const pushed = useRef({ status: false, floor: false });

  useEffect(() => {
    let stopped = false;
    const off = window.station.onEvent((event) => {
      if (event.type === "status") {
        pushed.current.status = true;
        setStatus(event.status);
      } else {
        pushed.current.floor = true;
        setFloor(event.floor);
      }
    });
    const fail = (cause: unknown): void => {
      if (!stopped) setError(cause instanceof Error ? cause.message : "The station did not start");
    };
    window.station.getStatus().then((s) => {
      if (!stopped && !pushed.current.status) setStatus(s);
    }, fail);
    window.station.getFloor().then((f) => {
      if (!stopped && !pushed.current.floor) setFloor(f);
    }, fail);
    return () => {
      stopped = true;
      off();
    };
  }, []);

  const refresh = useCallback(() => {
    window.station.getStatus().then(setStatus, (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "The station did not answer");
    });
  }, []);

  return { status, floor, error, refresh };
}
