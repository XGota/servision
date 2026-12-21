import { useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useAuth, type SignInFailure } from "../../auth/AuthProvider.tsx";
import { ops } from "../../i18n/ops.ts";
import { t } from "../../i18n/strings.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../../theme.ts";
import { signInErrorText } from "../SignInScreen.tsx";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { flexGrow: 1, padding: space.xl, gap: space.lg, justifyContent: "center", maxWidth: 480, width: "100%", alignSelf: "center" },
    title: { ...type.title, fontSize: 26, color: p.ink, textAlign: "center" },
    hint: { ...type.body, color: p.muted, textAlign: "center", marginBottom: space.sm },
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
    code: { letterSpacing: 8, fontSize: 22, fontVariant: ["tabular-nums"] },
    notice: { padding: space.md, borderRadius: 12, borderWidth: 1.5, backgroundColor: p.warn + p.tint, borderColor: p.warn },
    error: { padding: space.md, borderRadius: 12, borderWidth: 1.5, backgroundColor: p.crit + p.tint, borderColor: p.crit },
    message: { ...type.body, fontWeight: "700", color: p.ink },
    submit: { minHeight: touch, borderRadius: radius.md, backgroundColor: p.brand, alignItems: "center", justifyContent: "center" },
    submitDisabled: { opacity: 0.45 },
    submitText: { ...type.button, color: p.brandInk },
  });
}

function errorText(failure: SignInFailure): string {
  if (failure.reason === "not_admin") return ops.signIn.notAdmin;
  if (failure.reason === "invalid_credentials") return ops.signIn.invalid;
  return signInErrorText("owner", failure);
}

/** Servision Ops sign-in: e-mail, password and the 6-digit code of the authenticator app. Nothing else. */
export default function AdminSignInScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { state, signInAdmin } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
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
  const ready = email.trim().length > 0 && password.length > 0 && /^\d{6}$/.test(totp);

  const submit = async () => {
    if (!ready || submitting) return;
    setSubmitting(true);
    setError(null);
    const failure = await signInAdmin(email, password, totp);
    if (!mounted.current) return; // signed in: the screen is gone
    setSubmitting(false);
    if (failure) {
      setError(errorText(failure));
      setPassword("");
      setTotp("");
    }
  };

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" testID="sign-in">
        <Text style={s.title} accessibilityRole="header">
          {ops.signIn.title}
        </Text>
        <Text style={s.hint}>{ops.signIn.hint}</Text>
        {ended && !error ? (
          <View style={s.notice} accessibilityRole="alert" testID="sign-in-notice">
            <Text style={s.message}>{t.signIn.sessionEnded}</Text>
          </View>
        ) : null}
        <View>
          <Text style={s.label}>{ops.signIn.email}</Text>
          <TextInput
            style={s.input}
            value={email}
            onChangeText={setEmail}
            accessibilityLabel={ops.signIn.email}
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
          <Text style={s.label}>{ops.signIn.password}</Text>
          <TextInput
            style={s.input}
            value={password}
            onChangeText={setPassword}
            accessibilityLabel={ops.signIn.password}
            testID="input-password"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="current-password"
            textContentType="password"
            returnKeyType="next"
            editable={!submitting}
          />
        </View>
        <View>
          <Text style={s.label}>{ops.signIn.totp}</Text>
          <TextInput
            style={[s.input, s.code]}
            value={totp}
            onChangeText={(text) => setTotp(text.replace(/\D/g, "").slice(0, 6))}
            accessibilityLabel={ops.signIn.totp}
            accessibilityHint={ops.signIn.totpHint}
            testID="input-totp"
            keyboardType="number-pad"
            autoComplete="one-time-code"
            textContentType="oneTimeCode"
            maxLength={6}
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
            editable={!submitting}
          />
        </View>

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
