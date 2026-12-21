import { Redirect } from "expo-router";
import { isManagerRole, useAuth } from "../auth/AuthProvider.tsx";
import InboxScreen from "../screens/InboxScreen.tsx";
import { VARIANT } from "../variant.ts";

/** A waiter starts in the Inbox; the owner and managers start on the Floor (their Inbox is "Detyrat"). */
export default function Index() {
  const { state } = useAuth();
  // Servision Ops starts on its Incidents queue.
  if (VARIANT === "ops") return <Redirect href="/incidents" />;
  const role = state.status === "signed_in" ? state.venue?.role : null;
  return isManagerRole(role) ? <Redirect href="/floor" /> : <InboxScreen />;
}
