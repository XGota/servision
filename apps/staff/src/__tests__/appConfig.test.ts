/**
 * app.config.ts: the default is the staff app exactly as app.json had it; APP_VARIANT=ops is Servision Ops.
 * (`npx expo config --type public --json` gives the same values; this keeps them from drifting.)
 */
import type { ExpoConfig } from "expo/config";

function load(variant: string | undefined, appEnv?: string): ExpoConfig {
  const before = process.env.APP_VARIANT;
  const beforeEnv = process.env.APP_ENV;
  if (variant === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = variant;
  if (appEnv === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = appEnv;
  try {
    let config: ExpoConfig | undefined;
    jest.isolateModules(() => {
      config = (require("../../app.config.ts") as { default: ExpoConfig }).default;
    });
    return config!;
  } finally {
    if (before === undefined) delete process.env.APP_VARIANT;
    else process.env.APP_VARIANT = before;
    if (beforeEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = beforeEnv;
  }
}

describe("app.config.ts", () => {
  it("is the staff app by default", () => {
    const c = load(undefined);
    expect(c.name).toBe("Servision");
    expect(c.slug).toBe("servision-staff");
    expect(c.scheme).toBe("servision");
    expect(c.ios?.bundleIdentifier).toBe("ks.servision.staff");
    expect(c.android?.package).toBe("ks.servision.staff");
    expect(c.android?.adaptiveIcon?.backgroundColor).toBe("#2F4BB8");
    expect(c.extra?.variant).toBe("staff");
  });

  it("treats an unknown variant as the staff app", () => {
    expect(load("something").ios?.bundleIdentifier).toBe("ks.servision.staff");
  });

  it("is Servision Ops with APP_VARIANT=ops", () => {
    const c = load("ops");
    expect(c.name).toBe("Servision Ops");
    expect(c.scheme).toBe("servision-ops");
    expect(c.ios?.bundleIdentifier).toBe("ks.servision.ops");
    expect(c.android?.package).toBe("ks.servision.ops");
    expect(c.android?.adaptiveIcon?.backgroundColor).not.toBe("#2F4BB8");
    expect(c.extra?.variant).toBe("ops");
  });

  it("keeps the same plugins in both", () => {
    const staff = load(undefined).plugins;
    expect(load("ops").plugins).toEqual(staff);
    expect(staff).toContain("expo-secure-store");
  });

  it("allows cleartext http only in a development build", () => {
    const cleartext = (appEnv?: string) => {
      const plugin = load(undefined, appEnv).plugins?.find((p) => Array.isArray(p) && p[0] === "expo-build-properties");
      return (plugin as [string, { android: { usesCleartextTraffic: boolean } }]).at(1) as { android: { usesCleartextTraffic: boolean } };
    };
    expect(cleartext("development").android.usesCleartextTraffic).toBe(true);
    expect(cleartext(undefined).android.usesCleartextTraffic).toBe(false);
    expect(cleartext("production").android.usesCleartextTraffic).toBe(false);
  });
});
