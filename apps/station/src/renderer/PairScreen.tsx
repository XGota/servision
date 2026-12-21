import { useState, type FormEvent } from "react";
import { PAIRING_CODE_LENGTH, STATION_NAME_MAX, typedPairingCode } from "../shared/pairing-code.ts";
import type { PairFailure, PairResult, StationStatus } from "../shared/ipc.ts";

type Failure = Extract<PairResult, { ok: false }>;

/** What each failure means to the person at the till. `detail` (a storage or till-key message) is shown below it. */
function describeFailure(failure: Failure): string {
  const labels: Record<PairFailure, string> = {
    already_paired: "This station is already paired.",
    busy: "Pairing is already in progress.",
    key_not_ready: "The till key is not ready, so the station cannot be paired yet.",
    storage_unavailable: "This computer cannot keep the pairing safely (secure storage is unavailable). The code was not used.",
    storage_failed: "The pairing could not be stored on this computer. Ask the owner for a new code.",
    invalid_code: "Code not valid. Check it, or ask the owner for a new one (a code works once and for 15 minutes).",
    invalid_name: `The station name must be 1 to ${STATION_NAME_MAX} characters.`,
    invalid_public_key: "The backend did not accept this station's till key.",
    rate_limited:
      failure.retryAfterSeconds === undefined
        ? "Too many attempts. Wait a moment and try again."
        : `Too many attempts. Try again in ${failure.retryAfterSeconds} s.`,
    network: "No answer from the backend. The code may already be used: ask the owner to check the stations list, or for a new code.",
    server: "The backend had a problem. Try again in a moment.",
  };
  return labels[failure.reason];
}

/**
 * First run, and after a station is unpaired or revoked: trade the owner's one-time code for the station's
 * token. The token is kept by the main process; this screen only sends the code and the name.
 */
export function PairScreen({ status }: { status: StationStatus }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const pairing = status.pairing;
  const notice = pairing.state === "unpaired" ? pairing.notice : null;
  const ready = code.length === PAIRING_CODE_LENGTH && name.trim().length > 0;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    window.station.pair({ code, name }).then(
      (result) => {
        setBusy(false);
        if (!result.ok) setFailure(result);
        // On success the main process pushes the new status, which replaces this screen.
      },
      (cause: unknown) => {
        setBusy(false);
        setFailure({ ok: false, reason: "server", message: cause instanceof Error ? cause.message : "The station did not answer" });
      },
    );
  };

  return (
    <main className="pair">
      <form className="pair-card" onSubmit={submit} aria-labelledby="pair-title">
        <span className="logo" aria-hidden="true">S</span>
        <h1 id="pair-title">Lidh këtë stacion</h1>
        <p className="muted">Pair this station. The owner creates a code in the Servision app (Stations); it works once, for 15 minutes.</p>

        {notice === null ? null : (
          <p className="notice" role="alert">
            {notice.kind === "revoked" ? <b>Stacioni u shkëput. </b> : null}
            {notice.message}
          </p>
        )}
        {status.key.state === "ready" ? null : (
          <p className="notice" role="alert">
            Till key not ready ({status.key.state}): {status.key.message}
          </p>
        )}

        <label htmlFor="pair-code">Kodi / Code</label>
        <input
          id="pair-code"
          className="code-input"
          value={code}
          onChange={(e) => setCode(typedPairingCode(e.target.value))}
          maxLength={PAIRING_CODE_LENGTH}
          inputMode="text"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="K7M2QXWA"
          aria-describedby="pair-code-help"
          autoFocus
        />
        <small id="pair-code-help" className="muted">
          {PAIRING_CODE_LENGTH} characters; there is no 0, O, 1, I or L.
        </small>

        <label htmlFor="pair-name">Emri i stacionit / Station name</label>
        <input
          id="pair-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={STATION_NAME_MAX}
          autoComplete="off"
          placeholder="Banaku"
        />

        {failure === null ? null : (
          <p className="notice" role="alert">
            {describeFailure(failure)}
            {failure.message === "" || failure.reason === "invalid_code" || failure.reason === "rate_limited" ? null : <small> {failure.message}</small>}
          </p>
        )}

        <div className="buttons">
          <button type="submit" disabled={!ready || busy}>
            {busy ? "Duke lidhur…" : "Lidh / Pair"}
          </button>
        </div>
      </form>
    </main>
  );
}
