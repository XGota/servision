import { describe, expect, it } from "vitest";
import { headerUrlFilter, rewriteHeaders, type HeaderPolicy } from "./headers.ts";

const dev: HeaderPolicy = { devServerUrl: "http://localhost:5199/", csp: "default-src 'none'" };

describe("rewriteHeaders (dev server only)", () => {
  it("sets the CSP on dev-server responses, replacing one of any case, and keeps the other headers", () => {
    const out = rewriteHeaders("http://localhost:5199/index.html", { "Content-Type": ["text/html"], "content-security-policy": ["x"] }, dev);
    expect(out).toEqual({ "Content-Type": ["text/html"], "Content-Security-Policy": ["default-src 'none'"] });
  });

  it("adds no CORS header for anyone: the renderer does not call the backend", () => {
    expect(rewriteHeaders("http://127.0.0.1:18080/api/x", { A: ["1"] }, dev)).toEqual({ A: ["1"] });
    expect(rewriteHeaders("http://localhost:5199/x.js", undefined, dev)["Access-Control-Allow-Origin"]).toBeUndefined();
  });

  it("leaves other origins alone", () => {
    expect(rewriteHeaders("https://example.com/x", { A: ["1"] }, dev)).toEqual({ A: ["1"] });
  });

  it("registers for the dev server's origin only", () => {
    expect(headerUrlFilter(dev)).toEqual(["http://localhost:5199/*"]);
  });
});
