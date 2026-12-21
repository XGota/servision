import { RequireAdmin } from "../../components/OpsParts.tsx";
import VenuesScreen from "../../screens/ops/VenuesScreen.tsx";

/** Servision Ops only. */
export default function VenuesRoute() {
  return (
    <RequireAdmin>
      <VenuesScreen />
    </RequireAdmin>
  );
}
