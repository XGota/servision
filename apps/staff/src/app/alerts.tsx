import { RequireManager } from "../components/RequireManager.tsx";
import AlertsScreen from "../screens/AlertsScreen.tsx";

/** Owner and managers only (the navigator leaves the route out for a waiter; this is the second lock). */
export default function AlertsRoute() {
  return (
    <RequireManager>
      <AlertsScreen />
    </RequireManager>
  );
}
