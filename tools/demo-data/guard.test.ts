import { describe, expect, it } from "vitest";
import { checkApiUrl, isInside, isLocalHost } from "./guard.ts";

describe("isLocalHost", () => {
  it.each(["localhost", "LOCALHOST", "demo.localhost", "a.b.localhost", "127.0.0.1", "127.255.255.254", "[::1]", "::1", "localhost."])(
    "%s is local",
    (host) => expect(isLocalHost(host)).toBe(true),
  );

  it.each(["example.com", "localhost.example.com", "notlocalhost", "128.0.0.1", "10.0.0.5", "192.168.1.2", "127.0.0.1.example.com", "127.0.0", "127.0.0.256", "[::2]", "0.0.0.0", "api.servision.test"])(
    "%s is not",
    (host) => expect(isLocalHost(host)).toBe(false),
  );
});

describe("checkApiUrl", () => {
  it.each([
    "http://127.0.0.1:18080",
    "http://localhost:8080/",
    "http://demo.localhost:8080",
    "http://127.1.2.3",
    "http://[::1]:8080",
    "https://localhost:8443",
  ])("accepts %s without --allow-remote", (url) => {
    expect(checkApiUrl(url, false)).toBe(url.replace(/\/+$/, ""));
  });

  it("strips trailing slashes", () => {
    expect(checkApiUrl("http://localhost:8080///", false)).toBe("http://localhost:8080");
  });

  it.each(["https://api.example.com", "http://api.example.com", "http://10.0.0.5:8080", "http://127.0.0.1.example.com", "http://[::2]:80"])(
    "refuses %s without --allow-remote, with a message that names the flag",
    (url) => {
      expect(() => checkApiUrl(url, false)).toThrow(/refusing to run against .*--allow-remote/s);
    },
  );

  it("with --allow-remote takes https hosts and refuses plain http", () => {
    expect(checkApiUrl("https://api.example.com/", true)).toBe("https://api.example.com");
    expect(() => checkApiUrl("http://api.example.com", true)).toThrow(/needs an https URL/);
  });

  it("refuses things that are not http(s) URLs", () => {
    expect(() => checkApiUrl("not a url", false)).toThrow(/not a URL/);
    expect(() => checkApiUrl("ftp://localhost", false)).toThrow(/http or https/);
    expect(() => checkApiUrl("file:///etc/passwd", true)).toThrow(/http or https/);
  });

  it("is not fooled by userinfo or a look-alike host", () => {
    expect(() => checkApiUrl("http://localhost@evil.example.com", false)).toThrow(/refusing/);
    expect(() => checkApiUrl("http://127.0.0.1@evil.example.com:8080", false)).toThrow(/refusing/);
  });
});

describe("isInside", () => {
  it("is true for the base and below, false for siblings and parents", () => {
    expect(isInside("/r/tools/demo-data/out", "/r/tools/demo-data/out")).toBe(true);
    expect(isInside("/r/tools/demo-data/out/run1", "/r/tools/demo-data/out")).toBe(true);
    expect(isInside("/r/tools/demo-data/out2", "/r/tools/demo-data/out")).toBe(false);
    expect(isInside("/r/tools/demo-data", "/r/tools/demo-data/out")).toBe(false);
    expect(isInside("/tmp/creds", "/r/tools/demo-data/out")).toBe(false);
    expect(isInside("/r/tools/demo-data/out/../x", "/r/tools/demo-data/out")).toBe(false);
  });
});
