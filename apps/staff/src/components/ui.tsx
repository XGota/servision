import { useContext, useMemo, type ReactNode } from "react";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputProps,
} from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { o } from "../i18n/owner.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";

/** Building blocks of the owner screens, in the prototypes' language: rounded cards, 48 px targets, state colours. */

function makeStyles(p: Palette) {
  return StyleSheet.create({
    card: {
      backgroundColor: p.surface,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderColor: p.line,
      padding: space.lg,
      gap: space.md,
    },
    button: {
      minHeight: touch,
      paddingHorizontal: space.lg,
      borderRadius: radius.md,
      alignItems: "center",
      justifyContent: "center",
      borderWidth: 1.5,
      borderColor: p.brand,
      backgroundColor: p.brand,
    },
    buttonSecondary: { backgroundColor: p.surface, borderColor: p.line },
    buttonDanger: { backgroundColor: p.surface, borderColor: p.crit },
    buttonSmall: { minHeight: 40, paddingHorizontal: space.md },
    buttonDisabled: { opacity: 0.5 },
    buttonText: { ...type.button, fontSize: 16, color: p.brandInk },
    buttonTextSecondary: { color: p.ink },
    buttonTextDanger: { color: p.critInk },
    label: { ...type.meta, fontWeight: "700", color: p.muted, marginBottom: 4 },
    input: {
      minHeight: touch,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.paper,
      paddingHorizontal: space.md,
      fontSize: 17,
      color: p.ink,
    },
    inputError: { borderColor: p.crit },
    fieldError: { ...type.meta, color: p.critInk, marginTop: 4 },
    chip: {
      minHeight: 44,
      paddingHorizontal: space.md,
      borderRadius: radius.pill,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.surface,
      alignItems: "center",
      justifyContent: "center",
    },
    chipSelected: { borderColor: p.brand, backgroundColor: p.brand + p.tint },
    chipText: { fontSize: 15, fontWeight: "700", color: p.ink },
    chipTextSelected: { color: p.brand },
    banner: { padding: space.md, borderRadius: radius.md, borderWidth: 1.5 },
    bannerText: { ...type.body, fontWeight: "700", color: p.ink },
    sectionTitle: { ...type.meta, fontWeight: "800", color: p.muted, textTransform: "uppercase", letterSpacing: 0.5 },
    backdrop: { flex: 1, backgroundColor: "#000000", opacity: 0.45 },
    sheetWrap: { flex: 1, justifyContent: "flex-end" },
    // Both shrink when the keyboard takes room, so the ScrollView gives way and the header stays on screen.
    avoiding: { flexShrink: 1 },
    sheet: {
      flexShrink: 1,
      backgroundColor: p.surface,
      borderTopLeftRadius: radius.lg + 6,
      borderTopRightRadius: radius.lg + 6,
      paddingTop: space.sm,
    },
    // Shrinks to the room the sheet's maxHeight leaves, then scrolls.
    sheetScroll: { flexGrow: 0, flexShrink: 1 },
    grabber: { alignSelf: "center", width: 44, height: 5, borderRadius: 3, backgroundColor: p.line, marginBottom: space.sm },
    sheetHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space.lg },
    sheetTitle: { ...type.title, color: p.ink, flex: 1 },
    sheetBody: { padding: space.lg, gap: space.md, paddingBottom: space.xl },
  });
}

const NO_INSETS = { top: 0, bottom: 0, left: 0, right: 0 };

function useStyles() {
  const p = usePalette();
  return { p, s: useMemo(() => makeStyles(p), [p]) };
}

export function Card({ children, testID }: { children: ReactNode; testID?: string }) {
  const { s } = useStyles();
  return (
    <View style={s.card} testID={testID}>
      {children}
    </View>
  );
}

/** Small caps heading above a group of cards. */
export function SectionTitle({ children }: { children: string }) {
  const { s } = useStyles();
  return (
    <Text style={s.sectionTitle} accessibilityRole="header">
      {children}
    </Text>
  );
}

export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "secondary" | "danger";
  small?: boolean;
  busy?: boolean;
  disabled?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const { p, s } = useStyles();
  const { kind = "primary", small, busy, disabled } = props;
  const off = !!(busy || disabled);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ disabled: off, busy: !!busy }}
      disabled={off}
      testID={props.testID}
      onPress={props.onPress}
      style={[
        s.button,
        kind === "secondary" && s.buttonSecondary,
        kind === "danger" && s.buttonDanger,
        small && s.buttonSmall,
        off && s.buttonDisabled,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={kind === "primary" ? p.brandInk : p.ink} />
      ) : (
        <Text
          style={[s.buttonText, kind === "secondary" && s.buttonTextSecondary, kind === "danger" && s.buttonTextDanger]}
        >
          {props.label}
        </Text>
      )}
    </Pressable>
  );
}

/** A labelled text input with an optional error line. */
export function Field({ label, error, ...input }: TextInputProps & { label: string; error?: string | null }) {
  const { p, s } = useStyles();
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={p.muted}
        autoCorrect={false}
        {...input}
        style={[s.input, error ? s.inputError : null]}
      />
      {error ? (
        <Text style={s.fieldError} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** A pill to choose one (or several) of a few options. */
export function Chip(props: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
}) {
  const { s } = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected, disabled: !!props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={[s.chip, props.selected && s.chipSelected, props.disabled && s.buttonDisabled]}
    >
      <Text style={[s.chipText, props.selected && s.chipTextSelected]}>{props.label}</Text>
    </Pressable>
  );
}

/** An inline message: an error, a saved note, or information. */
export function Banner({ kind, text, testID }: { kind: "error" | "ok" | "info"; text: string; testID?: string }) {
  const { p, s } = useStyles();
  const color = kind === "error" ? p.crit : kind === "ok" ? p.ok : p.warn;
  return (
    <View
      style={[s.banner, { backgroundColor: color + p.tint, borderColor: color }]}
      accessibilityRole={kind === "error" ? "alert" : undefined}
      testID={testID}
    >
      <Text style={s.bannerText}>{text}</Text>
    </View>
  );
}

/** A bottom sheet over the screen: tap outside, the Close button or the system back closes it. */
export function Sheet(props: { visible: boolean; title: string; onClose: () => void; children: ReactNode; testID?: string }) {
  const { s } = useStyles();
  // The context, not `useSafeAreaInsets`: a sheet rendered without a provider (a bare component test) has no insets.
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;
  const { height } = useWindowDimensions();
  // The sheet never grows past the screen below the status bar, and its content clears the home indicator /
  // navigation bar, so the last button (Ruaj) is never under them.
  const maxHeight = Math.max(240, height - insets.top - space.xl);
  // The same room is kept above the sheet, so the keyboard's padding shrinks the sheet (its ScrollView) instead of
  // pushing the header above the status bar.
  const wrapStyle = [s.sheetWrap, { paddingTop: insets.top + space.xl }];
  return (
    <Modal
      visible={props.visible}
      transparent
      animationType="slide"
      onRequestClose={props.onClose}
    >
      <View style={wrapStyle} testID={props.testID}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={props.onClose} testID="sheet-backdrop">
          <View style={s.backdrop} />
        </Pressable>
        {/* "padding" on Android too: Android 15+ draws edge-to-edge (Expo SDK 58), where the window no longer resizes
            for the keyboard (adjustResize does nothing), and the Modal's translucent bar props are always on. */}
        <KeyboardAvoidingView
          behavior="padding"
          style={s.avoiding}
          testID={props.testID ? `${props.testID}-avoiding` : undefined}
        >
          <View style={[s.sheet, { maxHeight }]} testID={props.testID ? `${props.testID}-panel` : undefined}>
            <View style={s.grabber} />
            <View style={s.sheetHead}>
              <Text style={s.sheetTitle} accessibilityRole="header">
                {props.title}
              </Text>
              <Button label={o.common.close} kind="secondary" small onPress={props.onClose} testID="sheet-close" />
            </View>
            <ScrollView
              style={s.sheetScroll}
              contentContainerStyle={[s.sheetBody, { paddingBottom: space.xl + insets.bottom }]}
              keyboardShouldPersistTaps="handled"
              testID={props.testID ? `${props.testID}-scroll` : undefined}
            >
              {props.children}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

/** Asks first. Native dialog, so a stray tap cannot delete, revoke or rotate anything. */
export function confirmAction(options: {
  title: string;
  message?: string;
  confirmLabel: string;
  onConfirm: () => unknown;
}): void {
  Alert.alert(options.title, options.message, [
    { text: o.common.cancel, style: "cancel" },
    { text: options.confirmLabel, style: "destructive", onPress: () => void options.onConfirm() },
  ]);
}
