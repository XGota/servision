import { e4ToMinor, formatMinor } from "@servision/domain";

/** The backend's limit for `priceE4`: EUR 10 000. */
export const MAX_PRICE_E4 = 100_000_000;

/** Euro text from integer e4 (EUR 0.0001), rounded to the cent: 15000 -> "1,50 €", 12345600 -> "1.234,56 €". */
export function formatEuro(e4: number): string {
  const [whole = "0", cents = "00"] = formatMinor(e4ToMinor(e4)).split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  const digits = whole.replace("-", "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${sign}${digits},${cents} €`;
}

/**
 * Parses a price typed in euros with a comma or a point decimal ("1,50", "2", "0.5", at most 4 decimals) into
 * exact integer e4 without going through floating point. Null when it is not a price the backend accepts.
 */
export function parseEuroToE4(text: string): number | null {
  const match = /^(\d{1,5})(?:[.,](\d{1,4}))?$/.exec(text.trim());
  if (!match) return null;
  const e4 = Number(match[1]) * 10_000 + Number((match[2] ?? "").padEnd(4, "0"));
  return e4 <= MAX_PRICE_E4 ? e4 : null;
}

/** The inverse for editing: 15000 -> "1,50", 15050 -> "1,505" (at least two decimals, no trailing zeros beyond). */
export function priceInputText(e4: number): string {
  const whole = Math.floor(e4 / 10_000);
  const decimals = String(e4 % 10_000).padStart(4, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole},${decimals}`;
}
