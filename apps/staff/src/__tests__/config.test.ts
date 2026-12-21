import { resolveApiUrl } from "../config.ts";

describe("resolveApiUrl", () => {
  it("falls back to the host loopback in development", () => {
    expect(resolveApiUrl(undefined, true, "android")).toBe("http://10.0.2.2:8080");
    expect(resolveApiUrl("", true, "ios")).toBe("http://127.0.0.1:8080");
  });

  it("allows http in development and strips trailing slashes", () => {
    expect(resolveApiUrl("http://192.168.1.5:8080/", true, "ios")).toBe("http://192.168.1.5:8080");
  });

  it("refuses a missing URL in a release build", () => {
    expect(() => resolveApiUrl(undefined, false, "android")).toThrow(TypeError);
    expect(() => resolveApiUrl("  ", false, "ios")).toThrow(TypeError);
  });

  it("refuses plain http in a release build, loopback included", () => {
    expect(() => resolveApiUrl("http://api.example.test", false, "ios")).toThrow(/https/);
    expect(() => resolveApiUrl("http://127.0.0.1:8080", false, "ios")).toThrow(/https/);
  });

  it("accepts https in a release build", () => {
    expect(resolveApiUrl("https://api.example.test/", false, "android")).toBe("https://api.example.test");
  });

  it("refuses a value that is not a URL or not http(s)", () => {
    expect(() => resolveApiUrl("nonsense", true, "ios")).toThrow(TypeError);
    expect(() => resolveApiUrl("ftp://x.test", true, "ios")).toThrow(/http\(s\)/);
  });
});
