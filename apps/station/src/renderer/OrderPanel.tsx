import { useState } from "react";
import type { Table } from "@servision/api-client";
import type { PrintResult, StationStatus } from "../shared/ipc.ts";
import { STATE_LABEL, formatSince } from "./tables.ts";

interface OrderPanelProps {
  table: Table | null;
  status: StationStatus | null;
  now: number;
  /** Called after a print, so the status shown here is read again. */
  onPrinted(): void;
}

const KEY_FAILURE_LABEL: Record<Exclude<StationStatus["key"]["state"], "ready">, string> = {
  unavailable: "Not created",
  unreadable: "Unreadable",
  unwritable: "Could not be stored",
  missing: "Key file missing",
  failed: "Failed",
};

/** The right-hand panel. Order entry is not built yet, so the table part is a placeholder; the station part is real. */
export function OrderPanel({ table, status, now, onPrinted }: OrderPanelProps) {
  return (
    <aside className="panel" aria-label="Order panel">
      <div className="panel-head">
        {table === null ? (
          <h2>No table selected</h2>
        ) : (
          <h2>
            {table.name} <small>{table.area}</small>
          </h2>
        )}
      </div>
      <div className="panel-body">
        {table === null ? (
          <p className="muted">Tap a table on the floor to open its order here.</p>
        ) : (
          <>
            <p className={`state-chip st-${table.state}`}>
              {STATE_LABEL[table.state]} · {formatSince(table.since, now)}
            </p>
            <p className="muted">{table.seats} seats</p>
            <p className="placeholder">Menu, ticket and billing arrive with order entry (a later slice).</p>
          </>
        )}
      </div>
      <StationCard status={status} onPrinted={onPrinted} />
    </aside>
  );
}

const FEED_TEXT: Record<StationStatus["feed"], string> = {
  off: "Not connected",
  connecting: "Connecting…",
  open: "Connected (live)",
  closed: "Disconnected, retrying",
};

function StationCard({ status, onPrinted }: { status: StationStatus | null; onPrinted(): void }) {
  const [result, setResult] = useState<PrintResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [unpairError, setUnpairError] = useState<string | null>(null);

  const unpair = (): void => {
    setBusy(true);
    window.station.unpair().then(
      (r) => {
        setBusy(false);
        setConfirming(false);
        // On success the main process pushes the unpaired status and the pairing screen replaces this card.
        if (!r.ok) setUnpairError(r.message);
      },
      (cause: unknown) => {
        setBusy(false);
        setUnpairError(cause instanceof Error ? cause.message : "Unpairing failed");
      },
    );
  };

  const print = (copy: boolean): void => {
    setBusy(true);
    window.station.printTestReceipt({ copy }).then(
      (r) => {
        setResult(r);
        setBusy(false);
        onPrinted();
      },
      (cause: unknown) => {
        setResult({ ok: false, message: cause instanceof Error ? cause.message : "Printing failed" });
        setBusy(false);
      },
    );
  };

  if (status === null) {
    return (
      <section className="station" aria-label="Station">
        <h3>Station</h3>
        <p className="muted">Starting…</p>
      </section>
    );
  }
  const { key, journal, pairing } = status;
  return (
    <section className="station" aria-label="Station">
      <h3>Station</h3>
      <dl>
        <dt>Paired as</dt>
        <dd>
          {pairing.state === "paired" ? (
            <>
              <b>{pairing.stationName}</b> · venue <code>{pairing.venueId}</code>
            </>
          ) : (
            <span className="bad">Not paired</span>
          )}
        </dd>
        <dt>Backend</dt>
        <dd>
          <span className={status.feed === "open" ? "ok" : "bad"}>{FEED_TEXT[status.feed]}</span>
        </dd>
        <dt>Till key</dt>
        <dd>
          {key.state === "ready" ? (
            <>
              <span className="ok">Encrypted at rest</span>
              <code className="fingerprint">{key.fingerprint}</code>
              {key.warning === undefined ? null : <span className="bad">{key.warning}</span>}
            </>
          ) : (
            <span className="bad">
              {KEY_FAILURE_LABEL[key.state]}: {key.message}
            </span>
          )}
        </dd>
        <dt>Journal</dt>
        <dd>
          {journal.state === "ready" ? (
            <span className={journal.brokenAt === null ? "ok" : "bad"}>
              {journal.count} entries ·{" "}
              {journal.brokenAt === null ? "chain intact" : `chain broken at ${journal.brokenAt}`}
            </span>
          ) : (
            <span className="bad">{journal.message}</span>
          )}
        </dd>
        <dt>Virtual printer</dt>
        <dd>
          <code>{status.printerDir}</code>
        </dd>
      </dl>
      <div className="buttons">
        <button type="button" disabled={busy} onClick={() => print(false)}>
          Print test receipt
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => print(true)}>
          Print copy
        </button>
      </div>
      {pairing.state !== "paired" ? null : confirming ? (
        <div className="buttons confirm" role="group" aria-label="Confirm unpairing">
          <button type="button" className="danger" disabled={busy} onClick={unpair}>
            Unpair this station
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="buttons confirm">
          <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(true)}>
            Unpair…
          </button>
        </div>
      )}
      {unpairError === null ? null : (
        <p className="print-result bad" role="alert">
          {unpairError}
        </p>
      )}
      {result === null ? null : result.ok ? (
        <p className="print-result" role="status">
          Wrote {result.bytes} bytes{result.copy ? " (copy)" : ""} to <code>{result.path}</code>
        </p>
      ) : (
        <p className="print-result bad" role="alert">
          {result.message}
        </p>
      )}
    </section>
  );
}
