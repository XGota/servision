export type Lang = "sq" | "en";

const sq = {
  table: "Tavolina",
  loading: "Po ngarkohet menyja…",
  menu: "Menyja",
  waiter: "Kamarieri",
  call: "Thirr kamarierin",
  bill: "Kërko llogarinë",
  send: "Dërgo porosinë",
  sending: "Po dërgohet…",
  total: "Totali",
  emptyCart: "Zgjidh artikujt me +",
  addOne: "Shto një {name}",
  removeOne: "Hiq një {name}",
  quantity: "{name}, sasia {n}",
  switchLang: "Switch to English",
  langShort: "EN",
  noTableTitle: "Skano kodin QR në tavolinë",
  noTableBody: "Kjo faqe hapet nga kodi QR i vendosur në tavolinë.",
  notFoundTitle: "Tavolina nuk u gjet",
  notFoundBody: "Kodi QR nuk është i vlefshëm. Skanoje përsëri ose thirr kamarierin.",
  networkTitle: "Nuk ka lidhje",
  networkBody: "Serveri nuk u arrit. Kontrollo internetin dhe provo përsëri.",
  serverTitle: "Diçka shkoi keq",
  serverBody: "Menyja nuk u ngarkua. Provo përsëri pas pak.",
  retry: "Provo përsëri",
  closedTitle: "Tavolina është mbyllur",
  closedBody: "Llogaria e kësaj tavoline u mbyll. Për një porosi të re pyet kamarierin.",
  orderSentTitle: "Porosia u dërgua",
  orderSentBody: "Kamarieri do ta konfirmojë së shpejti.",
  orderMore: "Porosit edhe diçka",
  callSent: "Kamarieri u thirr. Do vijë së shpejti.",
  billSent: "Llogaria u kërkua. Kamarieri po e sjell.",
  rateLimited: "Shumë kërkesa. Provo përsëri pas {s} s.",
  rateLimitedNoTime: "Shumë kërkesa. Prit pak dhe provo përsëri.",
  tooManyVisits: "Kjo tavolinë nuk hapet dot me kodin QR tani. Kërko ndihmë nga kamarieri.",
  unknownItem: "Disa artikuj nuk janë më në dispozicion. Menyja u rifreskua.",
  invalidOrder: "Porosia nuk është e vlefshme. Kontrollo sasitë.",
  orderMaybeNotSent: "Porosia mund të mos jetë dërguar. Pyet kamarierin para se ta dërgosh përsëri.",
  maybeNotSent: "Mund të mos jetë dërguar. Pyet kamarierin ose provo përsëri.",
  dismiss: "Mbyll",
};

const en: Record<keyof typeof sq, string> = {
  table: "Table",
  loading: "Loading the menu…",
  menu: "Menu",
  waiter: "Waiter",
  call: "Call the waiter",
  bill: "Ask for the bill",
  send: "Send order",
  sending: "Sending…",
  total: "Total",
  emptyCart: "Pick items with +",
  addOne: "Add one {name}",
  removeOne: "Remove one {name}",
  quantity: "{name}, quantity {n}",
  switchLang: "Kalo në shqip",
  langShort: "SQ",
  noTableTitle: "Scan the QR code on your table",
  noTableBody: "This page opens from the QR code placed on the table.",
  notFoundTitle: "Table not found",
  notFoundBody: "This QR code is not valid. Scan it again or call the waiter.",
  networkTitle: "No connection",
  networkBody: "The server could not be reached. Check your internet and try again.",
  serverTitle: "Something went wrong",
  serverBody: "The menu did not load. Try again in a moment.",
  retry: "Try again",
  closedTitle: "This table is closed",
  closedBody: "The bill for this table is closed. For a new order, ask the waiter.",
  orderSentTitle: "Order sent",
  orderSentBody: "The waiter will confirm it shortly.",
  orderMore: "Order something else",
  callSent: "The waiter has been called. They will be right over.",
  billSent: "The bill was requested. The waiter is bringing it.",
  rateLimited: "Too many requests. Try again in {s} s.",
  rateLimitedNoTime: "Too many requests. Wait a moment and try again.",
  tooManyVisits: "This table can't be opened with the QR code right now. Please ask a member of staff.",
  unknownItem: "Some items are no longer available. The menu was refreshed.",
  invalidOrder: "The order is not valid. Check the quantities.",
  orderMaybeNotSent: "Your order may not have been sent. Check with the waiter before sending it again.",
  maybeNotSent: "It may not have been sent. Ask the waiter or try again.",
  dismiss: "Dismiss",
};

export type Key = keyof typeof sq;
export const STRINGS: Record<Lang, Record<Key, string>> = { sq, en };

export type Translate = (key: Key, params?: Record<string, string | number>) => string;

export function translator(lang: Lang): Translate {
  const table = STRINGS[lang];
  return (key, params) =>
    table[key].replace(/\{(\w+)\}/g, (whole, name: string) => (params && name in params ? String(params[name]) : whole));
}

const STORAGE_KEY = "servision.guest.lang";

/** Albanian unless the guest picked English before. Storage can throw (private mode), so it is guarded. */
export function loadLang(): Lang {
  try {
    return localStorage.getItem(STORAGE_KEY) === "en" ? "en" : "sq";
  } catch {
    return "sq";
  }
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // The choice just does not persist.
  }
}
