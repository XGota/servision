import { useState } from "react";
import type { Table } from "@servision/api-client";
import type { FloorSnapshot, StationStatus } from "../shared/ipc.ts";
import { Floor, Legend } from "./Floor.tsx";
import { OrderPanel } from "./OrderPanel.tsx";
import { PairScreen } from "./PairScreen.tsx";
import { STATE_LABEL } from "./tables.ts";
import { useNow } from "./useNow.ts";
import { useStation } from "./useStation.ts";

export function App() {
  const { status, floor, error, refresh } = useStation();

  if (error !== null) return <p className="fatal" role="alert">{error}</p>;
  if (status === null || floor === null) return <p className="fatal">Starting the station…</p>;
  if (status.pairing.state === "unpaired") return <PairScreen status={status} />;
  return <Till status={status} floor={floor} onRefresh={refresh} />;
}

const FEED_LABEL: Record<FloorSnapshot["feed"], string> = {
  off: "Not connected",
  connecting: "Connecting…",
  open: "Live",
  closed: "Offline, retrying",
};

function Till({ status, floor, onRefresh }: { status: StationStatus; floor: FloorSnapshot; onRefresh(): void }) {
  const now = useNow();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected: Table | null = floor.tables.find((t) => t.id === selectedId) ?? null;

  const inUse = floor.tables.filter((t) => t.state !== "free").length;
  const askingBill = floor.tables.filter((t) => t.state === "bill_requested").length;
  const stationName = status.pairing.state === "paired" ? status.pairing.stationName : "";

  return (
    <div className="till">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">S</span>
          <div>
            <b>Servision Station</b>
            <small>{stationName}</small>
          </div>
        </div>
        <nav className="tabs" aria-label="Sections">
          <button type="button" className="on" aria-current="page">Floor</button>
        </nav>
        <div className="top-right">
          <span className={`conn conn-${floor.feed}`} role="status">
            {FEED_LABEL[floor.feed]}
          </span>
          <time dateTime={new Date(now).toISOString()}>
            {new Date(now).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
          </time>
        </div>
      </header>
      <main className="body">
        <section className="floor-pane" aria-label="Floor">
          <div className="floor-head">
            <div>
              <h2>Floor</h2>
              <p className="muted">
                {floor.tables.length === 0
                  ? floor.complete
                    ? "No tables."
                    : "Waiting for table updates…"
                  : `${inUse} of ${floor.tables.length} tables${floor.complete ? "" : " seen"} in use · ${askingBill} asking for the bill`}
              </p>
            </div>
            <Legend />
          </div>
          {floor.error !== null ? (
            <p className="notice" role="alert">
              Cannot reach the backend: {floor.error}
            </p>
          ) : null}
          {floor.complete ? null : (
            <p className="muted" role="note">
              The backend does not let a station read the table list yet, so only tables that change after this station
              connected appear here.
            </p>
          )}
          <Floor tables={floor.tables} selectedId={selectedId} now={now} onSelect={(t) => setSelectedId(t.id === selectedId ? null : t.id)} />
          {selected === null ? null : <p className="sr-only">{selected.name}: {STATE_LABEL[selected.state]}</p>}
        </section>
        <OrderPanel table={selected} status={status} now={now} onPrinted={onRefresh} />
      </main>
    </div>
  );
}
