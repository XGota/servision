import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { t } from "../i18n/strings.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";

export const PIN_MIN = 4;
export const PIN_MAX = 6;

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    wrap: { alignItems: "center", gap: space.md },
    dots: { flexDirection: "row", gap: space.md, height: 20, alignItems: "center" },
    dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: p.muted },
    dotFilled: { backgroundColor: p.ink, borderColor: p.ink },
    hint: { ...type.meta, color: p.muted },
    grid: { width: 264, flexDirection: "row", flexWrap: "wrap", gap: space.md, justifyContent: "center" },
    key: {
      width: 80,
      height: 64,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.surface,
      alignItems: "center",
      justifyContent: "center",
      minHeight: touch,
    },
    keyPressed: { backgroundColor: p.surface2 },
    keyText: { fontSize: 26, fontWeight: "600", color: p.ink },
    keyBlank: { width: 80, height: 64 },
  });
}

/**
 * A numeric PIN pad: 4 to 6 digits, shown as dots. Controlled by the parent (`value` holds the digits), so the
 * sign-in screen can clear it after a wrong PIN.
 */
export function PinPad(props: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { value, onChange, disabled } = props;
  const press = (digit: string) => {
    if (!disabled && value.length < PIN_MAX) onChange(value + digit);
  };
  const back = () => {
    if (!disabled) onChange(value.slice(0, -1));
  };
  const key = (label: string, onPress: () => void, accessibilityLabel: string, testID: string) => (
    <Pressable
      key={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [s.key, pressed && s.keyPressed]}
    >
      <Text style={s.keyText}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={s.wrap} testID="pin-pad">
      <View
        style={s.dots}
        accessible
        accessibilityLabel={`${t.signIn.pin}: ${value.length}`}
        testID="pin-dots"
      >
        {Array.from({ length: Math.max(PIN_MIN, value.length) }, (_, i) => (
          <View key={i} style={[s.dot, i < value.length && s.dotFilled]} />
        ))}
      </View>
      <Text style={s.hint}>{t.signIn.pinHint}</Text>
      <View style={s.grid}>
        {KEYS.map((k) => key(k, () => press(k), k, `pin-key-${k}`))}
        <View style={s.keyBlank} />
        {key("0", () => press("0"), "0", "pin-key-0")}
        {key("⌫", back, t.signIn.deleteDigit, "pin-key-back")}
      </View>
    </View>
  );
}
