import { useCallback, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import type { AdminVenueSummary, CreatedVenue, NewVenue } from "@servision/api-client";
import { client } from "../../api.ts";
import { Banner, Button, Card, Field, SectionTitle } from "../../components/ui.tsx";
import { opsErrorMessage } from "../../ops/errors.ts";
import { ops } from "../../i18n/ops.ts";
import { radius, space, type, usePalette, type Palette } from "../../theme.ts";

const MAX_TABLES = 200;
const DEFAULT_SEATS = 4;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.md, paddingBottom: space.xl * 2 },
    hint: { ...type.meta, color: p.muted },
    title: { fontSize: 22, fontWeight: "800", color: p.ink },
    line: { ...type.body, color: p.ink },
    passwordBox: {
      alignItems: "center",
      gap: space.sm,
      padding: space.lg,
      borderRadius: radius.lg,
      borderWidth: 2,
      borderColor: p.warn,
      backgroundColor: p.warn + p.tint,
    },
    password: { fontSize: 26, fontWeight: "800", color: p.ink, letterSpacing: 1, fontFamily: "Courier", textAlign: "center" },
    passwordLabel: { ...type.meta, fontWeight: "800", color: p.warnInk, textTransform: "uppercase" },
    warning: { ...type.body, fontWeight: "700", color: p.ink, textAlign: "center" },
  });
}

/** "T1, T2; T3" as names. Empty pieces are dropped. */
export function parseTableNames(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STAFF_CODE = /^[A-Za-z0-9]{4,12}$/;
// The backend's own generator (VenueAdmin.randomCode): 6 characters from an alphabet without look-alikes.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 6;
// A venue made by our attempt cannot be older than the attempt; the margin covers a skewed clock on either side.
const CLOCK_SKEW_MS = 2 * 60_000;

/** A staff code the backend would accept and might have drawn itself. */
export function generateStaffCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET.charAt(Math.floor(Math.random() * CODE_ALPHABET.length));
  return code;
}

type Errors = Partial<Record<"name" | "staffCode" | "ownerName" | "ownerEmail" | "tables", string>>;

/** Checks the form like the backend will (backend/README.md "Create a venue"); returns what to show. */
export function validate(form: { name: string; staffCode: string; ownerName: string; ownerEmail: string; tables: string }): Errors {
  const errors: Errors = {};
  if (form.name.trim().length === 0 || form.name.trim().length > 80) errors.name = ops.newVenue.nameRequired;
  if (form.staffCode.trim().length > 0 && !STAFF_CODE.test(form.staffCode.trim())) errors.staffCode = ops.newVenue.staffCodeInvalid;
  if (form.ownerName.trim().length === 0) errors.ownerName = ops.newVenue.ownerNameRequired;
  if (!EMAIL.test(form.ownerEmail.trim())) errors.ownerEmail = ops.newVenue.emailInvalid;
  const names = parseTableNames(form.tables);
  if (names.length > MAX_TABLES) errors.tables = ops.newVenue.tablesTooMany;
  else if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) errors.tables = ops.newVenue.tablesDuplicate;
  return errors;
}

/** What the admin passes on to the owner. Held only in this screen's state, never stored. */
function CreatedCard({ created, onOpen, onAnother }: { created: CreatedVenue; onOpen: () => void; onAnother: () => void }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const [copyProblem, setCopyProblem] = useState(false);
  const password = created.owner.temporaryPassword;
  const copy = async () => {
    if (password === null) return;
    setCopyProblem(false);
    try {
      // React Native has no clipboard of its own and none is installed: the share sheet offers Copy.
      await Share.share({ message: password });
    } catch {
      setCopyProblem(true);
    }
  };
  return (
    <Card testID="venue-created">
      <Text style={s.title} accessibilityRole="header">
        {ops.newVenue.created(created.venue.name)}
      </Text>
      <Text style={s.line}>{ops.newVenue.codeLine(created.venue.staffCode)}</Text>
      <Text style={s.line}>{ops.newVenue.ownerLine(created.owner.displayName, created.owner.email)}</Text>
      <Text style={s.line}>{ops.newVenue.tablesLine(created.tables.length)}</Text>
      {password !== null ? (
        <View style={s.passwordBox} testID="temp-password-box">
          <Text style={s.passwordLabel}>{ops.newVenue.passwordTitle}</Text>
          <Text style={s.password} selectable testID="temp-password">
            {password}
          </Text>
          <Text style={s.warning} testID="temp-password-warning">
            {ops.newVenue.passwordWarning}
          </Text>
          <Button label={ops.newVenue.copy} kind="secondary" onPress={() => void copy()} testID="temp-password-copy" />
          {copyProblem ? <Banner kind="error" text={ops.newVenue.copyFailed} testID="temp-password-copy-failed" /> : null}
        </View>
      ) : (
        <Banner kind="info" text={ops.newVenue.existingUser(created.owner.email)} testID="existing-owner" />
      )}
      <Button label={ops.newVenue.openVenue} onPress={onOpen} testID="created-open" />
      <Button label={ops.newVenue.another} kind="secondary" onPress={onAnother} testID="created-another" />
    </Card>
  );
}

/** A venue the create call may have made before its reply was lost; the password is gone, so only the facts show. */
function RecoveredCard({
  venue,
  ownerKnown,
  onOpen,
  onAnother,
}: {
  venue: AdminVenueSummary;
  ownerKnown: boolean;
  onOpen: () => void;
  onAnother: () => void;
}) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const owner = venue.owners[0];
  return (
    <Card testID="venue-recovered">
      <Text style={s.title} accessibilityRole="header">
        {ops.newVenue.recovered(venue.name)}
      </Text>
      <Text style={s.line}>{ops.newVenue.codeLine(venue.staffCode)}</Text>
      {owner ? <Text style={s.line}>{ops.newVenue.ownerLine(owner.displayName, owner.email)}</Text> : null}
      <Banner kind="info" text={ownerKnown ? ops.newVenue.recoveredNoteExistingOwner : ops.newVenue.recoveredNote} testID="recovered-note" />
      <Button label={ops.newVenue.openVenue} onPress={onOpen} testID="recovered-open" />
      <Button label={ops.newVenue.another} kind="secondary" onPress={onAnother} testID="recovered-another" />
    </Card>
  );
}

/**
 * Creates a venue with its first owner (and, if given, its tables). The answer carries the owner's temporary
 * password once. It lives only in this screen's state: leaving the screen (another tab, or opening the venue)
 * clears it, and it is never written to storage or logged.
 */
export default function NewVenueScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const router = useRouter();
  const [name, setName] = useState("");
  const [staffCode, setStaffCode] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [tables, setTables] = useState("");
  const [area, setArea] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedVenue | null>(null);
  const [recovered, setRecovered] = useState<{ venue: AdminVenueSummary; ownerKnown: boolean } | null>(null);
  // Set after a network failure: the venue may exist (the server can still be working on it), so every
  // further attempt looks it up before creating again. Only a successful create or a fresh form clears it.
  // While unsure the name, staff code and owner e-mail are locked: the check and every retry must describe
  // the same venue as the first request.
  const [unsure, setUnsure] = useState(false);
  // When the first attempt of this form started (ms); a venue found by the check must be newer than that.
  const firstAttemptAt = useRef<number | null>(null);

  // The cleanup runs when the screen loses focus: the password does not survive a trip to another tab.
  useFocusEffect(
    useCallback(
      () => () => {
        setCreated(null);
        setRecovered(null);
      },
      [],
    ),
  );

  const clearForm = () => {
    setName("");
    setStaffCode("");
    setOwnerName("");
    setOwnerEmail("");
    setTables("");
    setArea("");
    setErrors({});
    setFailure(null);
    setUnsure(false);
    firstAttemptAt.current = null;
  };

  const another = () => {
    clearForm();
    setCreated(null);
    setRecovered(null);
  };

  /**
   * The venue a lost reply may have created: same staff code (submit always sends one), name and owner e-mail,
   * and made after the first attempt started (an older venue of the same owner with the same name is not ours). ownerKnown: that e-mail also owns
   * another venue, so the owner account existed before this attempt. Throws if the list cannot be read.
   */
  const lookUp = async (input: NewVenue): Promise<{ venue: AdminVenueSummary; ownerKnown: boolean } | null> => {
    const list = await client.adminListVenues();
    const code = input.staffCode?.toLowerCase();
    const email = input.owner.email.toLowerCase();
    const name = input.name.trim().toLowerCase();
    const since = (firstAttemptAt.current ?? Date.now()) - CLOCK_SKEW_MS;
    const ours = (v: AdminVenueSummary) =>
      v.name.trim().toLowerCase() === name &&
      v.owners.some((o) => o.email.toLowerCase() === email) &&
      (code === undefined || v.staffCode.toLowerCase() === code) &&
      Date.parse(v.createdAt) >= since;
    const venue = list.find(ours);
    if (!venue) return null;
    const ownerKnown = list.some((v) => v.id !== venue.id && v.owners.some((o) => o.email.toLowerCase() === email));
    return { venue, ownerKnown };
  };

  const submit = async () => {
    if (busy) return;
    const found = validate({ name, staffCode, ownerName, ownerEmail, tables });
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0) return;
    const names = parseTableNames(tables);
    // Always send a code: a blank field would make the backend draw a new one per request, and a retry after a
    // lost reply could then make a second venue. With one fixed code the backend answers staff_code_taken instead.
    let code = staffCode.trim();
    if (code.length === 0) {
      code = generateStaffCode();
      setStaffCode(code);
    }
    if (!unsure) firstAttemptAt.current = Date.now();
    const input: NewVenue = {
      name: name.trim(),
      staffCode: code,
      owner: { displayName: ownerName.trim(), email: ownerEmail.trim() },
      ...(names.length > 0
        ? { tables: names.map((tableName) => ({ name: tableName, ...(area.trim() ? { area: area.trim() } : {}), seats: DEFAULT_SEATS })) }
        : {}),
    };
    setBusy(true);
    const wasUnsure = unsure;
    try {
      if (unsure) {
        // An earlier attempt got no answer: do not create a second venue (or hit staff_code_taken) before checking.
        let existing: Awaited<ReturnType<typeof lookUp>>;
        try {
          existing = await lookUp(input);
        } catch {
          setFailure(ops.newVenue.checkFailed);
          return;
        }
        if (existing) {
          setRecovered(existing);
          clearForm();
          return;
        }
        // Nothing yet, but the earlier request may still be running on the server: the same code goes out again,
        // so if it finishes first the backend answers staff_code_taken and the check below runs again.
      }
      const answer = await client.adminCreateVenue(input);
      setCreated(answer);
      clearForm(); // a second tap or a return to this tab must not create the venue again
    } catch (error) {
      const code = (error as { message?: string }).message;
      if (code === "staff_code_taken") {
        // After a lost reply this can be our own venue made by the earlier request: check before blaming the code.
        let existing: Awaited<ReturnType<typeof lookUp>> = null;
        if (wasUnsure) {
          try {
            existing = await lookUp(input);
          } catch {
            setFailure(ops.newVenue.checkFailed);
            return;
          }
        }
        if (existing) {
          setRecovered(existing);
          clearForm();
        } else setErrors({ staffCode: opsErrorMessage(error) });
      }
      else if (code === "invalid_email") setErrors({ ownerEmail: opsErrorMessage(error) });
      else if ((error as { kind?: string }).kind === "network") {
        // The reply may have been lost after the venue was made; look before the admin can retry.
        setUnsure(true);
        try {
          const existing = await lookUp(input);
          if (existing) {
            setRecovered(existing);
            clearForm();
          } else setFailure(opsErrorMessage(error));
        } catch {
          setFailure(ops.newVenue.checkFailed);
        }
      } else setFailure(opsErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const open = (venueId: string) => {
    setCreated(null);
    setRecovered(null); // leaving: the password goes with it
    router.navigate({ pathname: "/venues/[id]", params: { id: venueId } });
  };

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" testID="new-venue">
        {created ? (
          <CreatedCard created={created} onOpen={() => open(created.venue.id)} onAnother={another} />
        ) : recovered ? (
          <RecoveredCard venue={recovered.venue} ownerKnown={recovered.ownerKnown} onOpen={() => open(recovered.venue.id)} onAnother={another} />
        ) : (
          <>
            <Card>
              <Field label={ops.newVenue.name} value={name}
                onChangeText={setName}
                error={errors.name}
                testID="venue-name"
                maxLength={80}
                editable={!unsure}
              />
              <Field
                label={ops.newVenue.staffCode}
                value={staffCode}
                onChangeText={setStaffCode}
                error={errors.staffCode}
                testID="venue-staff-code"
                autoCapitalize="characters"
                maxLength={12}
                editable={!unsure}
              />
              <Text style={s.hint}>{ops.newVenue.staffCodeHint}</Text>
            </Card>
            <Card>
              <Field
                label={ops.newVenue.ownerName}
                value={ownerName}
                onChangeText={setOwnerName}
                error={errors.ownerName}
                testID="owner-name"
                autoCapitalize="words"
              />
              <Field
                label={ops.newVenue.ownerEmail}
                value={ownerEmail}
                onChangeText={setOwnerEmail}
                error={errors.ownerEmail}
                testID="owner-email"
                autoCapitalize="none"
                keyboardType="email-address"
                editable={!unsure}
              />
            </Card>
            <Card>
              <SectionTitle>{ops.newVenue.tables}</SectionTitle>
              <Field
                label={ops.newVenue.tables}
                value={tables}
                onChangeText={setTables}
                error={errors.tables}
                placeholder="T1, T2, T3"
                testID="venue-tables-input"
                autoCapitalize="characters"
              />
              <Text style={s.hint}>{ops.newVenue.tablesHint}</Text>
              <Field label={ops.newVenue.area} value={area} onChangeText={setArea} placeholder="Salla" testID="venue-area" />
            </Card>
            {failure ? <Banner kind="error" text={failure} testID="create-failure" /> : null}
            <Button
              label={busy ? ops.newVenue.creating : ops.newVenue.create}
              busy={busy}
              onPress={() => void submit()}
              testID="create-venue"
            />
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
