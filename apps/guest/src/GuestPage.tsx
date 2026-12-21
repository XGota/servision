import type { Client, GuestResult, GuestView } from "@servision/api-client";
import { ApiError } from "@servision/api-client";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { KeyBook } from "./idempotency.ts";
import { type Key, type Lang, type Translate, translator } from "./i18n.ts";
import { formatEuro } from "./money.ts";

/** What the page needs from the API client, so tests can pass a mock. */
export type GuestClient = Pick<Client, "guestView" | "guestOrder" | "guestCall" | "guestBill">;

/** Backend limits (backend/README.md "Guest API"): 1 to 50 lines, quantity 1 to 50 each. */
const MAX_QUANTITY = 50;
const MAX_LINES = 50;

type Page =
  | { kind: "loading" }
  | { kind: "ready"; view: GuestView }
  | { kind: "not_found" }
  | { kind: "error"; reason: "network" | "server" };

interface Notice {
  tone: "ok" | "error";
  key: Key;
}

interface Props {
  client: GuestClient;
  token: string;
  lang: Lang;
  onToggleLang: () => void;
}

export function GuestPage({ client, token, lang, onToggleLang }: Props) {
  const t = useMemo(() => translator(lang), [lang]);
  const [page, setPage] = useState<Page>({ kind: "loading" });
  const [cart, setCart] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const [sentTotalE4, setSentTotalE4] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [limitedUntil, setLimitedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Idempotency keys: kept across retries of the same cart or action, renewed after a success.
  const keys = useRef(new KeyBook());

  const load = useCallback(
    async (silent: boolean) => {
      if (!silent) setPage({ kind: "loading" });
      try {
        const view = await client.guestView(token);
        setPage({ kind: "ready", view });
        const known = new Set(view.menu.flatMap((c) => c.items.map((i) => i.id)));
        setCart((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => known.has(id))));
      } catch (err) {
        if (err instanceof ApiError && err.kind === "not_found") setPage({ kind: "not_found" });
        else setPage({ kind: "error", reason: err instanceof ApiError && err.kind === "network" ? "network" : "server" });
      }
    },
    [client, token],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  // Counts the Retry-After wait down once a second; the actions stay disabled until it ends.
  useEffect(() => {
    if (limitedUntil === null) return;
    const id = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= limitedUntil) setLimitedUntil(null);
    }, 1000);
    return () => clearInterval(id);
  }, [limitedUntil]);

  const view = page.kind === "ready" ? page.view : null;
  const lines = useMemo(
    () =>
      (view?.menu ?? [])
        .flatMap((c) => c.items)
        .filter((i) => (cart[i.id] ?? 0) > 0)
        .map((i) => ({ menuItemId: i.id, quantity: cart[i.id] ?? 0, priceE4: i.priceE4 })),
    [view, cart],
  );
  const totalE4 = lines.reduce((sum, l) => sum + l.priceE4 * l.quantity, 0);
  const waitSeconds = limitedUntil === null ? 0 : Math.max(0, Math.ceil((limitedUntil - now) / 1000));
  const locked = busy || waitSeconds > 0;

  function setQuantity(itemId: string, next: number) {
    setCart((prev) => {
      const copy = { ...prev };
      if (next <= 0) delete copy[itemId];
      else copy[itemId] = Math.min(next, MAX_QUANTITY);
      return copy;
    });
  }

  // A network failure or a 500 does not prove the server skipped the write, so the message does not claim it.
  async function run<T>(
    slot: string,
    signature: string,
    request: (idempotencyKey: string) => Promise<GuestResult<T>>,
    onOk: (value: T) => void,
    maybeSentKey: Key,
  ) {
    if (locked) return;
    setBusy(true);
    setNotice(null);
    const result = await request(keys.current.begin(slot, signature));
    setBusy(false);
    if (result.ok) {
      keys.current.succeeded(slot);
      return onOk(result.value);
    }
    switch (result.reason) {
      case "idempotency_conflict":
        // cannot happen with one key per request; a new key on the next try makes it a new request
        keys.current.succeeded(slot);
        return setNotice({ tone: "error", key: maybeSentKey });
      case "not_found":
        return setPage({ kind: "not_found" });
      case "table_closed":
        return setClosed(true);
      case "rate_limited":
        if (result.retryAfterSeconds === undefined) return setNotice({ tone: "error", key: "rateLimitedNoTime" });
        setNow(Date.now());
        return setLimitedUntil(Date.now() + result.retryAfterSeconds * 1000);
      case "too_many_visits":
        // retrying does not help: the table needs the staff, not time
        return setNotice({ tone: "error", key: "tooManyVisits" });
      case "unknown_menu_item":
        setNotice({ tone: "error", key: "unknownItem" });
        return load(true);
      case "invalid_order":
        return setNotice({ tone: "error", key: "invalidOrder" });
      case "network":
      case "server":
        return setNotice({ tone: "error", key: maybeSentKey });
    }
  }

  const sendOrder = () => {
    const sent = lines.map(({ menuItemId, quantity }) => ({ menuItemId, quantity }));
    return run(
      "order",
      JSON.stringify(sent),
      (idempotencyKey) => client.guestOrder(token, sent, { idempotencyKey }),
      (receipt) => {
        // Steppers stay live while sending: take off only what was sent, keep anything added meanwhile.
        setCart((prev) => {
          const rest = { ...prev };
          for (const { menuItemId, quantity } of sent) {
            const left = (rest[menuItemId] ?? 0) - quantity;
            if (left > 0) rest[menuItemId] = left;
            else delete rest[menuItemId];
          }
          return rest;
        });
        setSentTotalE4(receipt.totalE4);
      },
      "orderMaybeNotSent",
    );
  };
  const callWaiter = () =>
    run("call", "", (idempotencyKey) => client.guestCall(token, { idempotencyKey }), () => setNotice({ tone: "ok", key: "callSent" }), "maybeNotSent");
  const askBill = () =>
    run("bill", "", (idempotencyKey) => client.guestBill(token, { idempotencyKey }), () => setNotice({ tone: "ok", key: "billSent" }), "maybeNotSent");

  const shownNotice: { tone: "ok" | "error"; text: string } | null =
    waitSeconds > 0
      ? { tone: "error", text: t("rateLimited", { s: waitSeconds }) }
      : notice && { tone: notice.tone, text: t(notice.key) };

  return (
    <div class="app">
      <header class="head">
        <div class="head-text">
          <h1>{view?.venue.name ?? "Servision"}</h1>
          {view && (
            <p class="table">
              {t("table")} <strong>{view.table.name}</strong>
            </p>
          )}
        </div>
        <button type="button" class="lang" lang={lang === "sq" ? "en" : "sq"} aria-label={t("switchLang")} onClick={onToggleLang}>
          {t("langShort")}
        </button>
      </header>

      <main class="main">
        {page.kind === "loading" && (
          <p class="state" role="status">
            {t("loading")}
          </p>
        )}
        {page.kind === "not_found" && <StatePanel title={t("notFoundTitle")} body={t("notFoundBody")} />}
        {page.kind === "error" && (
          <StatePanel
            title={t(page.reason === "network" ? "networkTitle" : "serverTitle")}
            body={t(page.reason === "network" ? "networkBody" : "serverBody")}
            action={{ label: t("retry"), run: () => void load(false) }}
          />
        )}
        {view && closed && <StatePanel title={t("closedTitle")} body={t("closedBody")} />}
        {view && !closed && (
          <>
            <section class="service" aria-label={t("waiter")}>
              <button type="button" class="btn" disabled={locked} onClick={() => void callWaiter()}>
                {t("call")}
              </button>
              <button type="button" class="btn" disabled={locked} onClick={() => void askBill()}>
                {t("bill")}
              </button>
            </section>
            {sentTotalE4 !== null ? (
              <section class="sent" role="status">
                <h2>{t("orderSentTitle")}</h2>
                <p>{t("orderSentBody")}</p>
                <p class="num sent-total">
                  {t("total")}: <strong>{formatEuro(sentTotalE4)}</strong>
                </p>
                <button type="button" class="btn" onClick={() => setSentTotalE4(null)}>
                  {t("orderMore")}
                </button>
              </section>
            ) : (
              <Menu view={view} cart={cart} t={t} onChange={setQuantity} canAddLine={lines.length < MAX_LINES} />
            )}
          </>
        )}
      </main>

      {view && !closed && (
        <div class="dock">
          {shownNotice && (
            <div class={`notice ${shownNotice.tone}`} role={shownNotice.tone === "error" ? "alert" : "status"}>
              <span>{shownNotice.text}</span>
              {waitSeconds === 0 && (
                <button type="button" class="dismiss" aria-label={t("dismiss")} onClick={() => setNotice(null)}>
                  ×
                </button>
              )}
            </div>
          )}
          {sentTotalE4 === null && (
            <div class="sendbar">
              <div class="sum">
                <span class="sum-label">{t("total")}</span>
                <strong class="num" data-testid="total">
                  {formatEuro(totalE4)}
                </strong>
              </div>
              <button type="button" class="btn primary" disabled={locked || lines.length === 0} onClick={() => void sendOrder()}>
                {busy ? t("sending") : t("send")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StatePanel(props: { title: string; body: string; action?: { label: string; run: () => void } }) {
  return (
    <section class="state-panel">
      <h2>{props.title}</h2>
      <p>{props.body}</p>
      {props.action && (
        <button type="button" class="btn primary" onClick={props.action.run}>
          {props.action.label}
        </button>
      )}
    </section>
  );
}

interface MenuProps {
  view: GuestView;
  cart: Record<string, number>;
  t: Translate;
  onChange: (itemId: string, quantity: number) => void;
  canAddLine: boolean;
}

function Menu({ view, cart, t, onChange, canAddLine }: MenuProps) {
  return (
    <>
      {view.menu.map((category) => (
        <section key={category.id} class="category" aria-labelledby={`cat-${category.id}`}>
          <h2 id={`cat-${category.id}`}>{category.name}</h2>
          <ul class="items">
            {category.items.map((item) => {
              const qty = cart[item.id] ?? 0;
              return (
                <li key={item.id} class="item">
                  <div class="item-text">
                    <span class="item-name">{item.name}</span>
                    <span class="item-price num">{formatEuro(item.priceE4)}</span>
                  </div>
                  <div class="stepper" role="group" aria-label={t("quantity", { name: item.name, n: qty })}>
                    {qty > 0 && (
                      <>
                        <button type="button" class="step" aria-label={t("removeOne", { name: item.name })} onClick={() => onChange(item.id, qty - 1)}>
                          <span aria-hidden="true">−</span>
                        </button>
                        <span class="qty num" aria-hidden="true">
                          {qty}
                        </span>
                      </>
                    )}
                    <button
                      type="button"
                      class="step"
                      aria-label={t("addOne", { name: item.name })}
                      disabled={qty >= MAX_QUANTITY || (qty === 0 && !canAddLine)}
                      onClick={() => onChange(item.id, qty + 1)}
                    >
                      <span aria-hidden="true">+</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}
