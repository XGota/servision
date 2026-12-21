import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { isManagerRole, useAuth } from "../auth/AuthProvider.tsx";
import FloorScreen from "../screens/FloorScreen.tsx";

/** The Floor tab. `?table=<id>` (from an Alerts row) opens that table's sheet. */
export default function FloorRoute() {
  const { state } = useAuth();
  const role = state.status === "signed_in" ? state.venue?.role : null;
  const { table } = useLocalSearchParams<{ table?: string }>();
  const router = useRouter();
  const handled = useCallback(() => router.setParams({ table: undefined }), [router]);
  return <FloorScreen canOverride={isManagerRole(role)} requestedTableId={table ?? null} onRequestHandled={handled} />;
}
