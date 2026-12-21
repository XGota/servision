import { describe, expect, it } from "vitest";
import { cleanPairingCode, cleanStationName, typedPairingCode } from "./pairing-code.ts";

describe("pairing codes", () => {
  it("typing upper-cases, drops characters the alphabet lacks and stops at 8", () => {
    expect(typedPairingCode("k7m2 qxwa")).toBe("K7M2QXWA");
    expect(typedPairingCode("k0o1il7-m2")).toBe("K7M2");
    expect(typedPairingCode("ABCDEFGHJKMN")).toBe("ABCDEFGH");
  });

  it("a code to send must be exactly 8 alphabet characters (case, spaces and dashes forgiven)", () => {
    expect(cleanPairingCode("k7m2-qxwa")).toBe("K7M2QXWA");
    expect(cleanPairingCode(" K7M2 QXWA ")).toBe("K7M2QXWA");
    expect(cleanPairingCode("K7M2QXW")).toBeNull();
    expect(cleanPairingCode("K7M2QXWAB")).toBeNull();
    // An ambiguous character is a typo, not something to delete.
    expect(cleanPairingCode("K7M2QXWO")).toBeNull();
    expect(cleanPairingCode("K7M2QXW1")).toBeNull();
    expect(cleanPairingCode("")).toBeNull();
  });

  it("a name is 1 to 60 characters after trimming", () => {
    expect(cleanStationName("  Banaku ")).toBe("Banaku");
    expect(cleanStationName("   ")).toBeNull();
    expect(cleanStationName("x".repeat(60))).toHaveLength(60);
    expect(cleanStationName("x".repeat(61))).toBeNull();
  });
});
