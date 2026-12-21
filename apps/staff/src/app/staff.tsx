import { RequireManager } from "../components/RequireManager.tsx";
import StaffScreen from "../screens/StaffScreen.tsx";

/** Owner and managers only (the navigator leaves the route out for a waiter; this is the second lock). */
export default function StaffRoute() {
  return (
    <RequireManager>
      <StaffScreen />
    </RequireManager>
  );
}
