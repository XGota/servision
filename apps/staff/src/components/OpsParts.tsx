import { useMemo, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { PairingCode, StationStatus } from "@servision/api-client";
import { useAuth } from "../auth/AuthProvider.tsx";
import { o } from "../i18n/owner.ts";
import { ops } from "../i18n/ops.ts";
import { t } from "../i18n/strings.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";
import { useNow } from "../useNow.ts";
import { VARIANT } from "../variant.ts";
import { StatusView } from "./StatusViews.tsx";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    account: { minHeight: touch - 8, minWidth: touch - 8, alignItems: "center", justifyContent: "center", marginRight: space.sm },
    codeBox: {
      alignItems: "center",
      gap: space.sm,
      padding: space.lg,
      borderRadius: radius.lg,
      borderWidth: 2,
      borderColor: p.brand,
      backgroundColor: p.brand + p.tint,
    },
    code: { fontSize: 44, fontWeight: "800", color: p.ink, letterSpacing: 4, textAlign: "center" },
    title: { fontSize: 17, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted, textAlign: "center" },
    pill: { paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1.5 },
    pillText: { ...type.badge },
  });
}

/** Header button of the Ops screens: who is signed in and Sign out (asks first). Not the staff app's, which knows venues. */
export function OpsAccountButton() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { state, signOut } = useAuth();
  if (state.status !== "signed_in") return null;
  const open = () =>
    Alert.alert(ops.account.title, ops.account.signedInAs(state.me.user?.displayName ?? ""), [
      { text: t.account.signOut, style: "destructive", onPress: () => void signOut() },
      { text: t.account.cancel, style: "cancel" },
    ]);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={ops.account.title} testID="account-button" onPress={open} style={s.account}>
      <Ionicons name="person-circle-outline" size={28} color={p.ink} />
    </Pressable>
  );
}

/** The Ops screens are for admin sessions only; the navigator hides them otherwise, this is the second lock. */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const admin = VARIANT === "ops" && state.status === "signed_in" && state.me.session.admin;
  if (!admin) {
    return <StatusView testID="forbidden" title={t.placeholder.forbiddenTitle} hint={t.placeholder.forbiddenHint} />;
  }
  return <>{children}</>;
}

/** "K7M2QXWA" as "K7M2 QXWA", easier to read out and type. */
const groupCode = (code: string) => code.replace(/(.{4})(?=.)/g, "$1 ");

/** A pairing code, large, with a countdown to `expiresAt` that ticks every second. */
export function PairingCodeBox({ pairing }: { pairing: PairingCode }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow(1000);
  const left = Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000));
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <View style={s.codeBox} testID="pairing-box">
      <Text style={s.code} testID="pairing-code" accessibilityLabel={pairing.code.split("").join(" ")}>
        {groupCode(pairing.code)}
      </Text>
      {left > 0 ? (
        <>
          <Text style={s.title} testID="pairing-countdown">
            {ops.detail.pairingExpiresIn(clock)}
          </Text>
          <Text style={s.meta}>{ops.detail.pairingHint}</Text>
        </>
      ) : (
        <Text style={s.title} testID="pairing-expired">
          {ops.detail.pairingExpired}
        </Text>
      )}
    </View>
  );
}

/** Online / not seen / revoked, coloured as in the owner Settings. */
export function StationPill({ status }: { status: StationStatus }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const color = status === "online" ? p.ok : status === "stale" ? p.warn : p.muted;
  return (
    <View style={[s.pill, { borderColor: color, backgroundColor: color + p.tint }]}>
      <Text style={[s.pillText, { color: p.ink }]}>{o.settings.stationStatus[status]}</Text>
    </View>
  );
}
