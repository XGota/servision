import { assertSafeInt } from "@servision/domain";
import type { Clock } from "./clock.ts";

/** Kosovo has no zone of its own in the tz database; it uses Belgrade's. */
export const KOSOVO_TIME_ZONE = "Europe/Belgrade";

const dateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: KOSOVO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Calendar date in Kosovo at the instant `epochMs`, as "YYYY-MM-DD". Intl does the DST
 * arithmetic, so a day is 23 h or 25 h long on the two change days (the last Sundays of
 * March and October) and nothing here assumes 24 h.
 */
export function kosovoDate(epochMs: number): string {
  assertSafeInt(epochMs, "epochMs");
  const parts = dateFormat.formatToParts(new Date(epochMs));
  const get = (type: string): string => {
    const part = parts.find((p) => p.type === type);
    if (part === undefined) throw new Error(`Intl did not return a ${type} part`);
    return part.value;
  };
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export interface DailyNumber {
  /** Kosovo calendar date the number belongs to, "YYYY-MM-DD". */
  readonly date: string;
  /** 1 for the first receipt of that date, then 2, 3, ... */
  readonly dailyNo: number;
}

/**
 * Daily receipt counter: starts at 1 and restarts at 1 at midnight Kosovo time.
 *
 * `state` is what to persist; pass it back to the constructor after a restart.
 *
 * If the clock moves backwards across midnight, the counter does not go back to the earlier
 * date: it keeps counting on the latest date it has seen, so numbers never repeat.
 */
export class DailyReceiptCounter {
  readonly #clock: Clock;
  #date: string | null;
  #last: number;

  constructor(clock: Clock, state?: DailyNumber) {
    this.#clock = clock;
    this.#date = state?.date ?? null;
    this.#last = state?.dailyNo ?? 0;
  }

  next(): DailyNumber {
    const today = kosovoDate(this.#clock());
    // ISO dates compare correctly as strings.
    if (this.#date === null || today > this.#date) {
      this.#date = today;
      this.#last = 0;
    }
    this.#last += 1;
    return { date: this.#date, dailyNo: this.#last };
  }

  /** The last number issued, or null before the first. */
  get state(): DailyNumber | null {
    return this.#date === null ? null : { date: this.#date, dailyNo: this.#last };
  }
}
