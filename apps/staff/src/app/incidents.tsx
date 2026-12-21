import { RequireAdmin } from "../components/OpsParts.tsx";
import IncidentsScreen from "../screens/ops/IncidentsScreen.tsx";

/** Servision Ops only (the staff app's navigator leaves the route out; this is the second lock). */
export default function IncidentsRoute() {
  return (
    <RequireAdmin>
      <IncidentsScreen />
    </RequireAdmin>
  );
}
