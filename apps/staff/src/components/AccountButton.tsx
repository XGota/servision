import { useMemo } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useAuth } from "../auth/AuthProvider.tsx";
import { t } from "../i18n/strings.ts";
import { useLive } from "../live/LiveProvider.tsx";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    row: { flexDirection: "row", alignItems: "center", gap: space.xs, marginRight: space.sm },
    button: { minHeight: touch - 8, minWidth: touch - 8, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6, paddingHorizontal: 6 },
    tasksText: { ...type.button, fontSize: 15, color: p.brand },
    badge: {
      minWidth: 20,
      height: 20,
      borderRadius: radius.pill,
      backgroundColor: p.crit,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 5,
    },
    badgeText: { color: p.onCrit, fontSize: 12, fontWeight: "800" },
    link: { minHeight: touch, alignItems: "center", justifyContent: "center", paddingHorizontal: space.lg },
    linkText: { ...type.button, color: p.brand },
  });
}

/** Who is signed in, with Change venue (several memberships) and Sign out; a confirmation, so no stray taps. */
export function AccountButton() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { state, signOut, selectVenue } = useAuth();
  if (state.status !== "signed_in") return null;
  const { me, venue } = state;
  const open = () => {
    const name = me.user?.displayName ?? "";
    const where = venue ? `${venue.name} (${t.account.role[venue.role]})` : "";
    Alert.alert(t.account.title, t.account.signedInAs(name, where), [
      ...(me.session.venueId === null && me.memberships.length > 1
        ? [{ text: t.account.changeVenue, onPress: () => void selectVenue(null) }]
        : []),
      { text: t.account.signOut, style: "destructive" as const, onPress: () => void signOut() },
      { text: t.account.cancel, style: "cancel" as const },
    ]);
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.account.title}
      testID="account-button"
      onPress={open}
      style={s.button}
    >
      <Ionicons name="person-circle-outline" size={28} color={p.ink} />
    </Pressable>
  );
}

/** The owner's way into the Inbox: "Detyrat" with the number of unclaimed tasks. */
export function TasksButton() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const router = useRouter();
  const { open } = useLive();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.tabs.tasks}
      testID="tasks-button"
      onPress={() => router.navigate("/tasks")}
      style={s.button}
    >
      <Text style={s.tasksText}>{t.tabs.tasks}</Text>
      {open.length > 0 ? (
        <View style={s.badge}>
          <Text style={s.badgeText}>{open.length}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Top-right of a screen header: optionally the Tasks entry, then the account button. */
export function HeaderActions({ tasks = false }: { tasks?: boolean }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  return (
    <View style={s.row}>
      {tasks ? <TasksButton /> : null}
      <AccountButton />
    </View>
  );
}

/** A plain "Sign out" text button for the screens that have no header (venue picker, restore failure). */
export function SignOutLink() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { signOut } = useAuth();
  return (
    <Pressable accessibilityRole="button" testID="sign-out" onPress={() => void signOut()} style={s.link}>
      <Text style={s.linkText}>{t.account.signOut}</Text>
    </Pressable>
  );
}
