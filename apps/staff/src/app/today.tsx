import { RequireManager } from "../components/RequireManager.tsx";
import TodayScreen from "../screens/TodayScreen.tsx";

/** Owner and managers only (the navigator leaves the route out for a waiter; this is the second lock). */
export default function TodayRoute() {
  return (
    <RequireManager>
      <TodayScreen />
    </RequireManager>
  );
}
