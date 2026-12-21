import { RequireManager } from "../components/RequireManager.tsx";
import MenuScreen from "../screens/MenuScreen.tsx";

/** Owner and managers only (the navigator leaves the route out for a waiter; this is the second lock). */
export default function MenuRoute() {
  return (
    <RequireManager>
      <MenuScreen />
    </RequireManager>
  );
}
