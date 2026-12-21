import { describe, expect, it } from "vitest";
import { FakeAtkTransport } from "./atk-transport.ts";

const coupon = (n: number) => ({ base64Proto: `proto-${n}`, signatureB64: `sig-${n}` });

describe("FakeAtkTransport", () => {
  it("accepts by default and records what it was given", async () => {
    const atk = new FakeAtkTransport();
    expect(await atk.submit(coupon(1))).toEqual({ status: "accepted" });
    expect(atk.received).toEqual([coupon(1)]);
    expect(atk.accepted).toEqual([coupon(1)]);
  });

  it("rejects with the configured reason, and does not count it as accepted", async () => {
    const atk = new FakeAtkTransport({ mode: "reject", rejectReason: "bad NUI" });
    expect(await atk.submit(coupon(1))).toEqual({ status: "rejected", reason: "bad NUI" });
    expect(atk.received).toHaveLength(1);
    expect(atk.accepted).toHaveLength(0);
  });

  it("answers unavailable on a timeout and when offline, with different reasons", async () => {
    const atk = new FakeAtkTransport({ mode: "timeout" });
    expect(await atk.submit(coupon(1))).toEqual({ status: "unavailable", reason: "timeout" });
    atk.mode = "offline";
    expect(await atk.submit(coupon(2))).toEqual({ status: "unavailable", reason: "offline" });
    expect(atk.accepted).toHaveLength(0);
  });

  it("the mode can change between calls", async () => {
    const atk = new FakeAtkTransport({ mode: "offline" });
    expect((await atk.submit(coupon(1))).status).toBe("unavailable");
    atk.mode = "accept";
    expect((await atk.submit(coupon(1))).status).toBe("accepted");
  });

  it("tracks the most calls waiting at once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const atk = new FakeAtkTransport({ beforeAnswer: () => gate });
    const a = atk.submit(coupon(1));
    const b = atk.submit(coupon(2));
    expect(atk.maxInFlight).toBe(2);
    release();
    await Promise.all([a, b]);
    expect(atk.accepted).toHaveLength(2);
  });
});
