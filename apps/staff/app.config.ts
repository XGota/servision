import type { ExpoConfig } from "expo/config";

/**
 * One codebase, two apps. The default is the staff app (waiters, owners and managers). `APP_VARIANT=ops` builds
 * Servision Ops, the internal admin app: another bundle id and package, name, scheme and a dark-navy icon
 * background so the two are told apart on a home screen. The variant also goes into `extra.variant`, which the
 * app reads at runtime (`src/variant.ts`).
 */
const variant: "ops" | "staff" = process.env.APP_VARIANT === "ops" ? "ops" : "staff";
const ops = variant === "ops";

/**
 * Cleartext http is for development builds only: it is switched on with `APP_ENV=development` (set it in the dev
 * profile of eas.json, or when running `expo prebuild` / `expo run:android` locally). Any other value, or none, is a
 * release build and Android then refuses plain http. An opt-in flag is used, not an opt-out, so a forgotten variable
 * fails safe. The app also refuses a non-https API URL in a release bundle (`src/config.ts`).
 */
const development = process.env.APP_ENV === "development";

const config: ExpoConfig = {
  name: ops ? "Servision Ops" : "Servision",
  slug: ops ? "servision-ops" : "servision-staff",
  scheme: ops ? "servision-ops" : "servision",
  version: "0.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  ...(ops ? { backgroundColor: "#12213F" } : {}),
  ios: {
    bundleIdentifier: ops ? "ks.servision.ops" : "ks.servision.staff",
    supportsTablet: true,
  },
  android: {
    package: ops ? "ks.servision.ops" : "ks.servision.staff",
    adaptiveIcon: {
      backgroundColor: ops ? "#12213F" : "#2F4BB8",
      foregroundImage: "./assets/android-icon-foreground.png",
      backgroundImage: "./assets/android-icon-background.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    "expo-router",
    "expo-status-bar",
    [
      "expo-build-properties",
      {
        android: {
          usesCleartextTraffic: development,
        },
      },
    ],
    "expo-secure-store",
  ],
  extra: { variant },
};

export default config;
