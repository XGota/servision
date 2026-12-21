import { useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useAuth, type SignInFailure } from "../auth/AuthProvider.tsx";
import { PIN_MIN, PinPad } from "../components/PinPad.tsx";
import { DEMO } from "../config.ts";
import { t } from "../i18n/strings.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";

type Mode = "owner" | "staff";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { flexGrow: 1, padding: space.xl, gap: space.lg, justifyContent: "center", maxWidth: 480, width: "100%", alignSelf: "center" },
    title: { ...type.title, fontSize: 26, color: p.ink, textAlign: "center", marginBottom: space.sm },
    demoNote: { ...type.meta, color: p.muted, textAlign: "center" },
    modes: { flexDirection: "row", backgroundColor: p.surface2, borderRadius: radius.md, padding: 4, gap: 4 },
    mode: { flex: 1, minHeight: touch - 4, alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
    modeActive: { backgroundColor: p.surface, borderWidth: 1.5, borderColor: p.brand },
    modeText: { ...type.button, color: p.muted },
    modeTextActive: { color: p.brand },
    label: { ...type.meta, fontWeight: "700", color: p.muted, marginBottom: 4 },
    input: {
      minHeight: touch,
      borderWidth: 1.5,
      borderColor: p.line,
      borderRadius: radius.md,
      backgroundColor: p.surface,
      paddingHorizontal: space.md,
      fontSize: 17,
      color: p.ink,
    },
    notice: { padding: space.md, borderRadius: 12, borderWidth: 1.5, backgroundColor: p.warn + p.tint, borderColor: p.warn },
    error: { padding: space.md, borderRadius: 12, borderWidth: 1.5, backgroundColor: p.crit + p.tint, borderColor: p.crit },
    message: { ...type.body, fontWeight: "700", color: p.ink },
    submit: {
      minHeight: touch,
      borderRadius: radius.md,
      backgroundColor: p.brand,
      alignItems: "center",
      justifyContent: "center",
    },
    submitDisabled: { opacity: 0.45 },
    submitText: { ...type.button, color: p.brandInk },
  });
}

/** The text for a failed sign-in: wrong credentials (worded per mode), lockout in minutes, limits, network. */
export function signInErrorText(mode: Mode, failure: SignInFailure): string {
  switch (failure.reason) {
    case "invalid_credentials":
      return mode === "owner" ? t.signIn.invalidOwner : t.signIn.invalidStaff;
    case "locked":
      // Lockouts last 5 minutes; if the wait is unknown say so rather than guess low.
      return t.signIn.locked(Math.max(1, Math.ceil((failure.retryAfterSeconds ?? 300) / 60)));
    case "rate_limited":
      return t.signIn.rateLimited(failure.retryAfterSeconds);
    case "busy":
      return t.signIn.busy;
    case "network":
      return t.signIn.network;
    case "bad_request":
      return t.signIn.badRequest;
    default:
      return t.signIn.server;
  }
}

/** Sign-in: "Pronar" (email and password) or "Staf" (venue code and PIN pad). */
export default function SignInScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { state, signInOwner, signInStaff } = useAuth();
  const [mode, setMode] = useState<Mode>("owner");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [venueCode, setVenueCode] = useState("");
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const ended = state.status === "signed_out" && state.notice === "session_ended";
  const ready =
    mode === "owner" ? email.trim().length > 0 && password.length > 0 : venueCode.trim().length > 0 && pin.length >= PIN_MIN;

  const submit = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setError(null);
    const failure = mode === "owner" ? await signInOwner(email, password) : await signInStaff(venueCode, pin);
    if (!mounted.current) return; // signed in: the screen is gone
    setSubmitting(false);
    if (failure) {
      setError(signInErrorText(mode, failure));
      if (mode === "staff") setPin("");
      else setPassword("");
    }
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" testID="sign-in">
        <Text style={s.title} accessibilityRole="header">
          {t.signIn.title}
        </Text>
        {DEMO ? (
          <Text style={s.demoNote} testID="sign-in-demo-note">
            {t.signIn.demoNote}
          </Text>
        ) : null}
        {ended && !error ? (
          <View style={s.notice} accessibilityRole="alert" testID="sign-in-notice">
            <Text style={s.message}>{t.signIn.sessionEnded}</Text>
          </View>
        ) : null}
        <View style={s.modes} accessibilityRole="tablist">
          {(["owner", "staff"] as const).map((m) => (
            <Pressable
              key={m}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === m }}
              testID={`mode-${m}`}
              onPress={() => switchMode(m)}
              style={[s.mode, mode === m && s.modeActive]}
            >
              <Text style={[s.modeText, mode === m && s.modeTextActive]}>
                {m === "owner" ? t.signIn.modeOwner : t.signIn.modeStaff}
              </Text>
            </Pressable>
          ))}
        </View>

        {mode === "owner" ? (
          <>
            <View>
              <Text style={s.label}>{t.signIn.email}</Text>
              <TextInput
                style={s.input}
                value={email}
                onChangeText={setEmail}
                accessibilityLabel={t.signIn.email}
                testID="input-email"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                textContentType="username"
                returnKeyType="next"
                editable={!submitting}
              />
            </View>
            <View>
              <Text style={s.label}>{t.signIn.password}</Text>
              <TextInput
                style={s.input}
                value={password}
                onChangeText={setPassword}
                accessibilityLabel={t.signIn.password}
                testID="input-password"
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={() => void submit()}
                editable={!submitting}
              />
            </View>
          </>
        ) : (
          <>
            <View>
              <Text style={s.label}>{t.signIn.venueCode}</Text>
              <TextInput
                style={s.input}
                value={venueCode}
                onChangeText={setVenueCode}
                accessibilityLabel={t.signIn.venueCode}
                testID="input-venue-code"
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={12}
                editable={!submitting}
              />
            </View>
            <PinPad value={pin} onChange={setPin} disabled={submitting} />
          </>
        )}

        {error ? (
          <View style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite" testID="sign-in-error">
            <Text style={s.message}>{error}</Text>
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready || submitting }}
          testID="sign-in-submit"
          onPress={() => void submit()}
          style={[s.submit, (!ready || submitting) && s.submitDisabled]}
        >
          <Text style={s.submitText}>{submitting ? t.signIn.submitting : t.signIn.submit}</Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
