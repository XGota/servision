import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../auth/AuthProvider.tsx";
import { o } from "../i18n/owner.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    bar: {
      flexDirection: "row",
      alignItems: "center",
      gap: space.md,
      paddingHorizontal: space.lg,
      paddingBottom: space.md,
      backgroundColor: p.warn + p.tint,
      borderBottomWidth: 1.5,
      borderBottomColor: p.warn,
    },
    text: { ...type.body, fontWeight: "700", color: p.ink, flex: 1 },
    button: { minHeight: touch - 8, paddingHorizontal: space.md, justifyContent: "center", borderRadius: radius.md },
    buttonText: { ...type.button, fontSize: 15, color: p.brand },
  });
}

/**
 * Shown above the app after the access to one venue was taken away while the user stays signed in (see
 * AuthProvider): which venue is gone, until dismissed or another venue is chosen.
 */
export function VenueLostBanner() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const insets = useSafeAreaInsets();
  const { state, dismissNotice } = useAuth();
  if (state.status !== "signed_in" || !state.notice) return null;
  return (
    <View style={[s.bar, { paddingTop: insets.top + space.sm }]} accessibilityRole="alert" testID="venue-lost-notice">
      <Text style={s.text}>{o.venueLost(state.notice.venueName)}</Text>
      <Pressable accessibilityRole="button" onPress={dismissNotice} style={s.button} testID="venue-lost-dismiss">
        <Text style={s.buttonText}>{o.dismiss}</Text>
      </Pressable>
    </View>
  );
}
