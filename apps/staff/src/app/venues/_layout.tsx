import { Stack } from "expo-router";
import { OpsAccountButton } from "../../components/OpsParts.tsx";
import { ops } from "../../i18n/ops.ts";
import { usePalette } from "../../theme.ts";

/** The Venues tab is a stack: the list, then a venue. Opening a venue from another tab still has the list below it. */
export const unstable_settings = { initialRouteName: "index" };

export default function VenuesLayout() {
  const p = usePalette();
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: p.surface },
        headerTitleStyle: { color: p.ink, fontWeight: "700", fontSize: 22 },
        headerTintColor: p.brand,
        headerShadowVisible: false,
        headerRight: () => <OpsAccountButton />,
        contentStyle: { backgroundColor: p.paper },
      }}
    >
      <Stack.Screen name="index" options={{ title: ops.venues.title }} />
      <Stack.Screen name="[id]" options={{ title: "" }} />
    </Stack>
  );
}
