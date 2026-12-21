import { e4ToMinor, formatMinor } from "@servision/domain";

/** Albanian euro text from integer e4 (EUR 0.0001): 15000 -> "1,50 €". Rounds to the cent for display. */
export function formatEuro(e4: number): string {
  return `${formatMinor(e4ToMinor(e4)).replace(".", ",")} €`;
}
