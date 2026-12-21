import { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    center: { flex: 1, alignItems: "center", justifyContent: "center", padding: space.xl, gap: space.sm },
    title: { ...type.title, color: p.ink, textAlign: "center" },
    hint: { ...type.body, color: p.muted, textAlign: "center" },
    button: {
      marginTop: space.md,
      minHeight: touch,
      paddingHorizontal: space.xl,
      borderRadius: radius.md,
      backgroundColor: p.brand,
      alignItems: "center",
      justifyContent: "center",
    },
    buttonText: { ...type.button, color: p.brandInk },
  });
}

/** Centered title and hint, with an optional action button (used for empty and error states). */
export function StatusView(props: {
  title: string;
  hint?: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  return (
    <View style={s.center} testID={props.testID}>
      <Text style={s.title}>{props.title}</Text>
      {props.hint ? <Text style={s.hint}>{props.hint}</Text> : null}
      {props.actionLabel && props.onAction ? (
        <Pressable accessibilityRole="button" onPress={props.onAction} style={s.button}>
          <Text style={s.buttonText}>{props.actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Centered spinner for the first load (never a blank screen). */
export function LoadingView(props: { label: string; testID?: string }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  return (
    <View style={s.center} testID={props.testID} accessibilityRole="progressbar" accessibilityLabel={props.label}>
      <ActivityIndicator size="large" color={p.brand} />
    </View>
  );
}
