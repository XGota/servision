import { describe, expect, it } from "vitest";
import { devServerUrl, isTrustedUrl } from "./trust.ts";

const app = { scheme: "servision-station", host: "app" };
const dev = "http://localhost:5199/";

describe("devServerUrl", () => {
  it("is honoured only when the app is not packaged", () => {
    expect(devServerUrl(dev, false)).toBe(dev);
    expect(devServerUrl(dev, true)).toBeUndefined();
    expect(devServerUrl(undefined, false)).toBeUndefined();
    expect(devServerUrl("", false)).toBeUndefined();
  });
});

describe("isTrustedUrl", () => {
  it("trusts the app's own pages", () => {
    expect(isTrustedUrl("servision-station://app/index.html", app, undefined)).toBe(true);
    expect(isTrustedUrl("servision-station://app/", app, undefined)).toBe(true);
  });

  it("does not trust look-alike app hosts or other schemes", () => {
    expect(isTrustedUrl("servision-station://app.evil.com/index.html", app, undefined)).toBe(false);
    expect(isTrustedUrl("servision-station://other/index.html", app, undefined)).toBe(false);
    expect(isTrustedUrl("https://app/index.html", app, undefined)).toBe(false);
    expect(isTrustedUrl("file:///index.html", app, undefined)).toBe(false);
    expect(isTrustedUrl("servision-station://app@evil.com/", app, undefined)).toBe(false);
  });

  it("trusts the dev server's origin only when there is a dev server", () => {
    expect(isTrustedUrl("http://localhost:5199/index.html", app, dev)).toBe(true);
    expect(isTrustedUrl("http://localhost:5199/index.html", app, undefined)).toBe(false);
  });

  it("compares origins: a host that merely starts with the dev origin is not trusted", () => {
    expect(isTrustedUrl("http://localhost:5199.evil.com/", app, dev)).toBe(false);
    expect(isTrustedUrl("http://localhost:51990/", app, dev)).toBe(false);
    expect(isTrustedUrl("http://localhost:5199@evil.com/", app, dev)).toBe(false);
    expect(isTrustedUrl("https://localhost:5199/", app, dev)).toBe(false);
  });

  it("refuses undefined and unparseable URLs", () => {
    expect(isTrustedUrl(undefined, app, dev)).toBe(false);
    expect(isTrustedUrl("not a url", app, dev)).toBe(false);
    expect(isTrustedUrl("", app, dev)).toBe(false);
  });
});
