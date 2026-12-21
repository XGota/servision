import { describe, expect, it } from "vitest";
import { checkApiBase, isLoopbackHost } from "./api-base.ts";

describe("checkApiBase", () => {
  it("accepts http(s) URLs and drops trailing slashes", () => {
    expect(checkApiBase("http://127.0.0.1:18080")).toBe("http://127.0.0.1:18080");
    expect(checkApiBase("https://api.example.com/v1//")).toBe("https://api.example.com/v1");
  });

  it("rejects anything else", () => {
    expect(() => checkApiBase("not a url")).toThrow(TypeError);
    expect(() => checkApiBase("file:///etc/passwd")).toThrow(/http/);
  });

  it("unpackaged, plain http to another host is allowed (development)", () => {
    expect(checkApiBase("http://192.168.1.20:18080", { isPackaged: false })).toBe("http://192.168.1.20:18080");
    expect(checkApiBase("http://api.example.com")).toBe("http://api.example.com");
  });

  it("packaged, plain http is refused unless the host is loopback; https is always fine", () => {
    expect(() => checkApiBase("http://api.example.com", { isPackaged: true })).toThrow(/https/);
    expect(() => checkApiBase("http://192.168.1.20:18080", { isPackaged: true })).toThrow(/https/);
    expect(() => checkApiBase("http://127.0.0.1.evil.com:18080", { isPackaged: true })).toThrow(/https/);
    expect(checkApiBase("https://api.example.com", { isPackaged: true })).toBe("https://api.example.com");
    expect(checkApiBase("http://127.0.0.1:18080", { isPackaged: true })).toBe("http://127.0.0.1:18080");
    expect(checkApiBase("http://localhost:18080", { isPackaged: true })).toBe("http://localhost:18080");
    expect(checkApiBase("http://[::1]:18080", { isPackaged: true })).toBe("http://[::1]:18080");
    expect(checkApiBase("http://127.5.6.7", { isPackaged: true })).toBe("http://127.5.6.7");
    expect(() => checkApiBase("http://app.localhost:18080", { isPackaged: true })).toThrow(/https/);
  });
});

describe("isLoopbackHost", () => {
  it("is true only for localhost, 127.0.0.0/8 and ::1", () => {
    for (const host of ["localhost", "LOCALHOST", "127.0.0.1", "127.255.0.3", "::1", "[::1]"]) expect(isLoopbackHost(host), host).toBe(true);
    for (const host of ["128.0.0.1", "10.0.0.1", "0.0.0.0", "localhost.evil.com", "app.localhost", "a.b.LOCALHOST", "127.0.0.1.evil.com", "::2", "example.com"]) expect(isLoopbackHost(host), host).toBe(false);
  });
});
