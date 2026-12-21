import { RequireManager } from "../components/RequireManager.tsx";
import SettingsScreen from "../screens/SettingsScreen.tsx";

/** Owner and managers only (the navigator leaves the route out for a waiter; this is the second lock). */
export default function SettingsRoute() {
  return (
    <RequireManager>
      <SettingsScreen />
    </RequireManager>
  );
}
