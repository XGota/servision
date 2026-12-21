import type { SignedCoupon } from "@servision/fiscal";

/**
 * What ATK said about one signed coupon.
 *
 * - `accepted`: ATK has the coupon. Nothing more to send.
 * - `rejected`: ATK read the coupon and refused it. Sending it again will not change that.
 * - `unavailable`: no answer (no network, a timeout, a 5xx). The coupon may or may not have arrived; send it again later.
 */
export type AtkResult =
  | { status: "accepted" }
  | { status: "rejected"; reason: string }
  | { status: "unavailable"; reason: string };

/**
 * The station's way to hand a signed coupon to ATK (`POST /pos/coupon`, per ATK's protocol). Implementations own their
 * timeout and must always settle: a hung request is reported as `unavailable`, never left pending, because the retry worker
 * waits for the answer before it sends the next coupon (or the same one again). They report failures as results; a throw is
 * treated as `unavailable` by the worker.
 *
 * There is no real implementation yet (ATK TEST needs the business's NUI); `FakeAtkTransport` stands in.
 */
export interface AtkTransport {
  submit(coupon: SignedCoupon): Promise<AtkResult>;
}

/** How the fake answers: `accept` and `reject` as named; `timeout` and `offline` both give `unavailable`, with those reasons. */
export type FakeAtkMode = "accept" | "reject" | "timeout" | "offline";

export interface FakeAtkOptions {
  mode?: FakeAtkMode;
  /** The reason `reject` answers with. */
  rejectReason?: string;
  /** Awaited inside `submit` before it answers, e.g. to hold a request open in a test. The mode is read after it. */
  beforeAnswer?: (coupon: SignedCoupon) => Promise<void> | void;
}

/** An `AtkTransport` for tests and for the station until ATK TEST is reachable. Records every call. */
export class FakeAtkTransport implements AtkTransport {
  mode: FakeAtkMode;
  rejectReason: string;
  readonly #beforeAnswer: FakeAtkOptions["beforeAnswer"];
  readonly #received: SignedCoupon[] = [];
  readonly #accepted: SignedCoupon[] = [];
  #inFlight = 0;
  #maxInFlight = 0;

  constructor(options: FakeAtkOptions = {}) {
    this.mode = options.mode ?? "accept";
    this.rejectReason = options.rejectReason ?? "rejected by the fake ATK";
    this.#beforeAnswer = options.beforeAnswer;
  }

  async submit(coupon: SignedCoupon): Promise<AtkResult> {
    this.#received.push(coupon);
    this.#inFlight += 1;
    this.#maxInFlight = Math.max(this.#maxInFlight, this.#inFlight);
    try {
      await this.#beforeAnswer?.(coupon);
      switch (this.mode) {
        case "accept":
          this.#accepted.push(coupon);
          return { status: "accepted" };
        case "reject":
          return { status: "rejected", reason: this.rejectReason };
        case "timeout":
          return { status: "unavailable", reason: "timeout" };
        case "offline":
          return { status: "unavailable", reason: "offline" };
      }
    } finally {
      this.#inFlight -= 1;
    }
  }

  /** Every coupon `submit` was called with, in order, whatever the answer was. */
  get received(): readonly SignedCoupon[] {
    return this.#received;
  }

  /** The coupons answered `accepted`, in order. */
  get accepted(): readonly SignedCoupon[] {
    return this.#accepted;
  }

  /** The most `submit` calls that were waiting for an answer at the same time. */
  get maxInFlight(): number {
    return this.#maxInFlight;
  }
}
