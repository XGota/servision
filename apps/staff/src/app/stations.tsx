import { RequireAdmin } from "../components/OpsParts.tsx";
import StationsScreen from "../screens/ops/StationsScreen.tsx";

/** Servision Ops only. */
export default function StationsRoute() {
  return (
    <RequireAdmin>
      <StationsScreen />
    </RequireAdmin>
  );
}
