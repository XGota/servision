import { describe, expect, it } from "vitest";
import { buildCsp } from "./csp.ts";

describe("buildCsp", () => {
  const csp = buildCsp();
  const directive = (name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `));

  it("allows the renderer no connections at all: the backend is reached from the main process", () => {
    expect(directive("connect-src")).toBe("connect-src 'none'");
    expect(csp).not.toMatch(/https?:|wss?:|127\.0\.0\.1|18080/);
  });

  it("allows scripts and styles from the app only, with no inline code", () => {
    expect(directive("script-src")).toBe("script-src 'self'");
    expect(directive("style-src")).toBe("style-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(directive("default-src")).toBe("default-src 'none'");
  });

  it("the dev variant adds only the Vite dev server (and inline scripts for React refresh), never an API origin", () => {
    const dev = buildCsp({ devServer: "http://localhost:5199" });
    expect(dev).toContain("script-src 'self' 'unsafe-inline'");
    expect(dev).toContain("connect-src http://localhost:5199 ws://localhost:5199");
    expect(dev).not.toContain("18080");
    expect(dev.split("; ").find((d) => d.startsWith("connect-src "))).not.toContain("'none'");
  });
});
