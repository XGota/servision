import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import { StatusBar } from "expo-status-bar";
import type { ComponentProps } from "react";
import { View } from "react-native";
import { AuthProvider, isManagerRole, useAuth, type ActiveVenue } from "../auth/AuthProvider.tsx";
import { HeaderActions, SignOutLink } from "../components/AccountButton.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { VenueLostBanner } from "../components/VenueLostBanner.tsx";
import { t } from "../i18n/strings.ts";
import { LiveProvider, useLive } from "../live/LiveProvider.tsx";
import { OpsTabs } from "../ops/OpsTabs.tsx";
import AdminSignInScreen from "../screens/ops/AdminSignInScreen.tsx";
import SignInScreen from "../screens/SignInScreen.tsx";
import VenuePickerScreen from "../screens/VenuePickerScreen.tsx";
import { usePalette } from "../theme.ts";
import { VARIANT } from "../variant.ts";

type IconName = ComponentProps<typeof Ionicons>["name"];

/**
 * The tabs of the signed-in app, by role. A waiter has the Inbox and the (read-only) Floor. The owner and
 * managers have Floor, Today, Alerts, Menu, Staff and Settings; their Inbox is the hidden `tasks` route,
 * opened from the Floor header. Screens a role may not open are protected: not in the bar, not reachable.
 */
function AppTabs({ role }: { role: ActiveVenue["role"] }) {
  const p = usePalette();
  const { open } = useLive();
  const manager = isManagerRole(role);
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
        headerRight: () => <HeaderActions />,
        tabBarActiveTintColor: p.brand,
        tabBarInactiveTintColor: p.muted,
        tabBarStyle: { backgroundColor: p.surface, borderTopColor: p.line },
        tabBarLabelStyle: { fontSize: manager ? 11 : 12.5, fontWeight: "700" },
        sceneStyle: { backgroundColor: p.paper },
      }}
    >
      {/* "/" is the waiter's Inbox; for managers it redirects to the Floor and has no tab. */}
      <Tabs.Screen
        name="index"
        options={{
          title: t.tabs.inbox,
          headerTitle: t.inbox.title,
          // Hidden by style, not `href: null`: that would also make the route unreachable by navigation.
          tabBarItemStyle: manager ? { display: "none" } : undefined,
          tabBarBadge: open.length > 0 ? open.length : undefined,
          tabBarBadgeStyle: { backgroundColor: p.crit, color: p.onCrit },
          tabBarIcon: icon("notifications"),
        }}
      />
      <Tabs.Screen
        name="floor"
        options={{
          title: t.tabs.floor,
          headerTitle: t.floor.title,
          headerRight: () => <HeaderActions tasks={manager} />,
          tabBarIcon: icon("grid"),
        }}
      />
      {/* Servision Ops' screens are files of this app too; the staff app never shows them. */}
      <Tabs.Protected guard={false}>
        <Tabs.Screen name="incidents" />
        <Tabs.Screen name="venues" />
        <Tabs.Screen name="new-venue" />
        <Tabs.Screen name="stations" />
      </Tabs.Protected>
      <Tabs.Protected guard={manager}>
        <Tabs.Screen name="today" options={{ title: t.tabs.today, tabBarIcon: icon("stats-chart") }} />
        <Tabs.Screen name="alerts" options={{ title: t.tabs.alerts, tabBarIcon: icon("warning") }} />
        <Tabs.Screen name="menu" options={{ title: t.tabs.menu, tabBarIcon: icon("restaurant") }} />
        <Tabs.Screen name="staff" options={{ title: t.tabs.staff, tabBarIcon: icon("people") }} />
        <Tabs.Screen name="settings" options={{ title: t.tabs.settings, tabBarIcon: icon("settings") }} />
        <Tabs.Screen
          name="tasks"
          options={{
            title: t.tabs.tasks,
            headerTitle: t.inbox.title,
            tabBarItemStyle: { display: "none" },
            tabBarIcon: icon("notifications"),
          }}
        />
      </Tabs.Protected>
    </Tabs>
  );
}

/** What the session state decides before any tab shows: restore, sign-in, venue choice, or the app. */
function Gate() {
  const { state, retryRestore } = useAuth();
  switch (state.status) {
    case "restoring":
      return <LoadingView testID="restoring" label={t.signIn.restoring} />;
    case "restore_failed":
      return (
        <>
          <StatusView
            testID="restore-failed"
            title={t.restore.title}
            hint={t.restore.hint}
            actionLabel={t.restore.retry}
            onAction={retryRestore}
          />
          <SignOutLink />
        </>
      );
    case "signed_out":
      return VARIANT === "ops" ? <AdminSignInScreen /> : <SignInScreen />;
    case "signed_in": {
      const { me, venue } = state;
      if (VARIANT === "ops") {
        // Servision Ops has no venue and no live feed. Sign-in and restore refuse anything but an admin session;
        // this is the last lock.
        if (!me.session.admin) {
          return (
            <>
              <StatusView testID="not-admin" title={t.placeholder.forbiddenTitle} hint={t.placeholder.forbiddenHint} />
              <SignOutLink />
            </>
          );
        }
        return <OpsTabs />;
      }
      const content = (() => {
        if (!me.user || me.memberships.length === 0) {
          return (
            <>
              <StatusView testID="no-venue" title={t.noVenue.title} hint={t.noVenue.hint} />
              <SignOutLink />
            </>
          );
        }
        if (!venue) return <VenuePickerScreen />;
        // One live store per venue and user: switching either starts a fresh one.
        return (
          <LiveProvider key={`${venue.id}:${me.user.id}`} venueId={venue.id} staffId={me.user.id}>
            <AppTabs role={venue.role} />
          </LiveProvider>
        );
      })();
      return (
        <View style={{ flex: 1 }}>
          <VenueLostBanner />
          {content}
        </View>
      );
    }
  }
}

/** The session first, then the tabs for the signed-in role. */
export default function RootLayout() {
  return (
    <AuthProvider>
      <StatusBar style="auto" />
      <Gate />
    </AuthProvider>
  );
}
