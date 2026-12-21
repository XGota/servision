import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { t } from "../i18n/strings.ts";
import { useLive } from "../live/LiveProvider.tsx";
import { space, type, usePalette, type Palette } from "../theme.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    banner: {
      paddingVertical: space.sm,
      paddingHorizontal: space.md,
      backgroundColor: p.crit + p.tint,
      borderBottomWidth: 1.5,
      borderBottomColor: p.crit,
    },
    text: { ...type.meta, fontWeight: "700", color: p.ink, textAlign: "center" },
  });
}

/** Shown while the live feed is not connected (see `offline` in the venue store). */
export function ConnectionBanner() {
  const { offline } = useLive();
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  if (!offline) return null;
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={s.banner} testID="connection-banner">
      <Text style={s.text}>{t.connection.offline}</Text>
    </View>
  );
}
