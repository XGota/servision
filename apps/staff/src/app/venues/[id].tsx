import { RequireAdmin } from "../../components/OpsParts.tsx";
import VenueDetailScreen from "../../screens/ops/VenueDetailScreen.tsx";

/** Servision Ops only. */
export default function VenueDetailRoute() {
  return (
    <RequireAdmin>
      <VenueDetailScreen />
    </RequireAdmin>
  );
}
