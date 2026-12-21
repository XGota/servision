import Constants from "expo-constants";

/**
 * Which app this build is: "ops" (Servision Ops, the admin app) or "staff" (waiters and owners). Set by
 * `APP_VARIANT` in app.config.ts into `extra.variant` and read here at runtime. Anything else is "staff".
 */
export type Variant = "ops" | "staff";

export const VARIANT: Variant = Constants.expoConfig?.extra?.variant === "ops" ? "ops" : "staff";
