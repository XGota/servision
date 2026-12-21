import { RequireAdmin } from "../components/OpsParts.tsx";
import NewVenueScreen from "../screens/ops/NewVenueScreen.tsx";

/** Servision Ops only. */
export default function NewVenueRoute() {
  return (
    <RequireAdmin>
      <NewVenueScreen />
    </RequireAdmin>
  );
}
