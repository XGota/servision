import { describe, expect, it } from "vitest";
import { checkProductionApiUrl } from "./apiUrl.ts";

describe("checkProductionApiUrl", () => {
  it.each(["https://api.example.test", "http://127.0.0.1:18080", "http://localhost:8080", "http://[::1]:8080"])("accepts %s", (url) => {
    expect(checkProductionApiUrl(url)).toBe(url);
  });

  it.each([undefined, "", "  ", "nonsense", "http://api.example.test", "http://10.0.0.5:8080", "ftp://api.example.test"])(
    "refuses %s",
    (url) => {
      expect(() => checkProductionApiUrl(url)).toThrow(/VITE_API_URL/);
    },
  );
});
