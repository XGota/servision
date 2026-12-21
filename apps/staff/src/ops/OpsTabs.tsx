import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import type { ComponentProps } from "react";
import { OpsAccountButton } from "../components/OpsParts.tsx";
import { ops } from "../i18n/ops.ts";
import { usePalette } from "../theme.ts";

type IconName = ComponentProps<typeof Ionicons>["name"];

/** The staff app's routes, which Servision Ops never shows (they are files in the same app). */
const STAFF_ROUTES = ["floor", "tasks", "today", "alerts", "menu", "staff", "settings"] as const;

/**
 * The tabs of Servision Ops: Incidents (home), Venues, New venue, Stations. Sign out is the account button in the
 * header. "/" redirects to Incidents and has no tab; the staff routes are protected, so not reachable either.
 */
export function OpsTabs() {
  const p = usePalette();
  const icon = (name: IconName) =>
    function TabIcon({ focused, size }: { focused: boolean; size: number }) {
      return <Ionicons name={name} size={size} color={focused ? p.brand : p.muted} />;
    };
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: p.surface },
        headerTitleStyle: { color: p.ink, fontWeight: "700", fontSize: 22 },
        headerShadowVisible: false,
        headerRight: () => <OpsAccountButton />,
        tabBarActiveTintColor: p.brand,
        tabBarInactiveTintColor: p.muted,
        tabBarStyle: { backgroundColor: p.surface, borderTopColor: p.line },
        tabBarLabelStyle: { fontSize: 12, fontWeight: "700" },
        sceneStyle: { backgroundColor: p.paper },
      }}
    >
      {/* Hidden by style, not `href: null`: that would also make the route unreachable by navigation. */}
      <Tabs.Screen name="index" options={{ tabBarItemStyle: { display: "none" } }} />
      <Tabs.Screen
        name="incidents"
        options={{ title: ops.tabs.incidents, headerTitle: ops.incidents.title, tabBarIcon: icon("alert-circle") }}
      />
      <Tabs.Screen name="venues" options={{ title: ops.tabs.venues, headerShown: false, tabBarIcon: icon("business") }} />
      <Tabs.Screen
        name="new-venue"
        options={{ title: ops.tabs.newVenue, headerTitle: ops.newVenue.title, tabBarIcon: icon("add-circle") }}
      />
      <Tabs.Screen
        name="stations"
        options={{ title: ops.tabs.stations, headerTitle: ops.stations.title, tabBarIcon: icon("hardware-chip") }}
      />
      <Tabs.Protected guard={false}>
        {STAFF_ROUTES.map((name) => (
          <Tabs.Screen key={name} name={name} />
        ))}
      </Tabs.Protected>
    </Tabs>
  );
}
