import type { ReactNode } from "react";
import { isManagerRole, useAuth } from "../auth/AuthProvider.tsx";
import { t } from "../i18n/strings.ts";
import { StatusView } from "./StatusViews.tsx";

/**
 * The owner screens are for the owner and managers. The navigator already leaves them out for a waiter; this is
 * the second lock, so a screen reached some other way (a deep link, a stale route) still shows nothing.
 */
export function RequireManager({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const role = state.status === "signed_in" ? state.venue?.role : null;
  if (!isManagerRole(role)) {
    return <StatusView testID="forbidden" title={t.placeholder.forbiddenTitle} hint={t.placeholder.forbiddenHint} />;
  }
  return <>{children}</>;
}
