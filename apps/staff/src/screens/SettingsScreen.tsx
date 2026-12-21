import { useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { TASK_PRIORITIES, type PairingCode, type QrCode, type Station, type TaskPriority, type VenueSettings } from "@servision/api-client";
import { client } from "../api.ts";
import { isOwnerRole, useSession } from "../auth/AuthProvider.tsx";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { Banner, Button, Card, Chip, Field, SectionTitle, confirmAction } from "../components/ui.tsx";
import { errorMessage } from "../errors.ts";
import { o } from "../i18n/owner.ts";
import { formatAge, t } from "../i18n/strings.ts";
import { radius, space, type, usePalette, type Palette } from "../theme.ts";
import { useNow } from "../useNow.ts";
import { useRemote } from "../useRemote.ts";

const NAME_MAX = 80;
const MIN_ESCALATION_MS = 1000;
const MAX_ESCALATION_MS = 86_400_000;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.md, paddingBottom: space.xl },
    head: { flexDirection: "row", alignItems: "center", gap: space.sm },
    headMain: { flex: 1 },
    title: { fontSize: 17, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
    big: { fontSize: 34, fontWeight: "800", color: p.ink, letterSpacing: 3 },
    code: { fontSize: 44, fontWeight: "800", color: p.ink, letterSpacing: 4, textAlign: "center" },
    codeBox: {
      alignItems: "center",
      gap: space.sm,
      padding: space.lg,
      borderRadius: radius.lg,
      borderWidth: 2,
      borderColor: p.brand,
      backgroundColor: p.brand + p.tint,
    },
    token: { ...type.meta, color: p.muted, fontFamily: "Courier" },
    row: { borderTopWidth: 1, borderTopColor: p.line, paddingTop: space.md, gap: space.sm },
    tag: { ...type.badge, color: p.ink },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** 90000 ms as "1,5". */
function minutesText(ms: number): string {
  return String(Math.round((ms / 60_000) * 100) / 100).replace(".", ",");
}

/** Typed minutes ("2", "1,5") as ms; null when outside 1 second to 24 hours or not a number. */
function parseMinutes(text: string): number | null {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(text.trim())) return null;
  const ms = Math.round(Number(text.trim().replace(",", ".")) * 60_000);
  return ms >= MIN_ESCALATION_MS && ms <= MAX_ESCALATION_MS ? ms : null;
}

/**
 * A list from the server plus the answers of the changes made here (a rotated token, a revoked station), which
 * show at once; when the server list is loaded again the patches are dropped, the new list being newer.
 */
function usePatched<T>(source: readonly T[], idOf: (item: T) => string): [T[], (item: T) => void] {
  const [patches, setPatches] = useState<Record<string, T>>({});
  useEffect(() => setPatches({}), [source]);
  const list = useMemo(() => source.map((item) => patches[idOf(item)] ?? item), [source, patches, idOf]);
  return [list, (item) => setPatches((now) => ({ ...now, [idOf(item)]: item }))];
}

const qrId = (code: QrCode) => code.tableId;
const stationId = (station: Station) => station.id;

function VenueCard({ settings }: { settings: VenueSettings }) {
  const { venue } = useSession();
  const s = useMakeStyles();
  const [name, setName] = useState(settings.name);
  const [languages, setLanguages] = useState<string[]>(settings.languages);
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const options = [...new Set([...Object.keys(o.settings.languageNames), ...settings.languages])];

  const toggle = (code: string) => {
    setSaved(false);
    setLanguages((now) => (now.includes(code) ? now.filter((x) => x !== code) : [...now, code]));
  };
  const save = async () => {
    const trimmed = name.trim();
    const invalid = trimmed.length === 0 ? o.staff.nameRequired : trimmed.length > NAME_MAX ? o.menu.nameTooLong : null;
    const noLanguage = languages.length === 0 ? o.settings.languageRequired : null;
    setProblem(invalid ?? noLanguage);
    setFailure(null);
    setSaved(false);
    if (invalid || noLanguage) return;
    setSaving(true);
    try {
      const next = await client.updateSettings(venue.id, { name: trimmed, languages });
      setName(next.name);
      setLanguages(next.languages);
      setSaved(true);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card testID="card-venue">
      <Field
        label={o.settings.venueName}
        value={name}
        onChangeText={(text) => {
          setSaved(false);
          setName(text);
        }}
        error={problem && languages.length > 0 ? problem : null}
        testID="venue-name"
      />
      <View>
        <Text style={s.meta}>{o.settings.languages}</Text>
        <View style={s.chips}>
          {options.map((code) => (
            <Chip
              key={code}
              label={`${o.settings.languageNames[code] ?? code}${languages[0] === code ? ` (${o.settings.defaultLanguage})` : ""}`}
              selected={languages.includes(code)}
              onPress={() => toggle(code)}
              testID={`language-${code}`}
            />
          ))}
        </View>
        {problem && languages.length === 0 ? <Banner kind="error" text={problem} testID="language-error" /> : null}
      </View>
      {failure ? <Banner kind="error" text={failure} testID="venue-error" /> : null}
      {saved ? <Banner kind="ok" text={o.common.saved} testID="venue-saved" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="venue-save" />
    </Card>
  );
}

function EscalationCard({ settings }: { settings: VenueSettings }) {
  const { venue } = useSession();
  const s = useMakeStyles();
  const [current, setCurrent] = useState(settings);
  const [texts, setTexts] = useState<Record<TaskPriority, string>>(() => ({
    high: minutesText(settings.escalationMs.high),
    medium: minutesText(settings.escalationMs.medium),
    low: minutesText(settings.escalationMs.low),
  }));
  const [tableAlert, setTableAlert] = useState(String(settings.tableAlertMinutes));
  const [problems, setProblems] = useState<Partial<Record<TaskPriority | "table", string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const adopt = (next: VenueSettings) => {
    setCurrent(next);
    setTexts({
      high: minutesText(next.escalationMs.high),
      medium: minutesText(next.escalationMs.medium),
      low: minutesText(next.escalationMs.low),
    });
    setTableAlert(String(next.tableAlertMinutes));
  };
  const edit = (priority: TaskPriority, text: string) => {
    setSaved(false);
    setTexts((now) => ({ ...now, [priority]: text }));
  };
  const save = async () => {
    const found: Partial<Record<TaskPriority | "table", string>> = {};
    const changed: { [P in TaskPriority]?: number } = {};
    for (const priority of TASK_PRIORITIES) {
      const ms = parseMinutes(texts[priority]);
      if (ms === null) found[priority] = o.settings.thresholdInvalid;
      else if (ms !== current.escalationMs[priority]) changed[priority] = ms;
    }
    const minutes = /^\d{1,3}$/.test(tableAlert.trim()) ? Number(tableAlert.trim()) : null;
    if (minutes === null || minutes < 1 || minutes > 240) found.table = o.settings.tableAlertInvalid;
    setProblems(found);
    setFailure(null);
    setSaved(false);
    if (Object.keys(found).length > 0 || minutes === null) return;
    const update = {
      ...(Object.keys(changed).length > 0 ? { escalationMs: changed } : {}),
      ...(minutes !== current.tableAlertMinutes ? { tableAlertMinutes: minutes } : {}),
    };
    if (Object.keys(update).length === 0) return setSaved(true);
    setSaving(true);
    try {
      adopt(await client.updateSettings(venue.id, update));
      setSaved(true);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  /** Back to the server default for one priority: saved at once. */
  const reset = async (priority: TaskPriority) => {
    setFailure(null);
    setSaved(false);
    try {
      adopt(await client.updateSettings(venue.id, { escalationMs: { [priority]: null } }));
      setSaved(true);
    } catch (error) {
      setFailure(errorMessage(error));
    }
  };
  return (
    <Card testID="card-escalation">
      <Text style={s.meta}>{o.settings.escalationHint}</Text>
      {TASK_PRIORITIES.map((priority) => (
        <View key={priority}>
          <Field
            label={o.settings.minutesFor(t.priority[priority])}
            value={texts[priority]}
            onChangeText={(text) => edit(priority, text)}
            keyboardType="decimal-pad"
            error={problems[priority]}
            testID={`threshold-${priority}`}
          />
          <View style={s.head}>
            <Text style={[s.meta, s.headMain]}>{o.settings.defaultIs(minutesText(current.escalationDefaultsMs[priority]))}</Text>
            <Button
              label={o.settings.reset}
              accessibilityLabel={`${o.settings.reset}: ${t.priority[priority]}`}
              kind="secondary"
              small
              disabled={current.escalationMs[priority] === current.escalationDefaultsMs[priority]}
              onPress={() => void reset(priority)}
              testID={`threshold-reset-${priority}`}
            />
          </View>
        </View>
      ))}
      <Field
        label={o.settings.tableAlert}
        value={tableAlert}
        onChangeText={(text) => {
          setSaved(false);
          setTableAlert(text);
        }}
        keyboardType="number-pad"
        error={problems.table}
        testID="table-alert"
      />
      {failure ? <Banner kind="error" text={failure} testID="escalation-error" /> : null}
      {saved ? <Banner kind="ok" text={o.common.saved} testID="escalation-saved" /> : null}
      <Button label={saving ? o.common.saving : o.common.save} busy={saving} onPress={() => void save()} testID="escalation-save" />
    </Card>
  );
}

function StaffCodeCard({ code: loaded }: { code: string }) {
  const { venue } = useSession();
  const s = useMakeStyles();
  const [rotated, setCode] = useState<string | null>(null);
  useEffect(() => setCode(null), [loaded]);
  const code = rotated ?? loaded;
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rotate = async () => {
    setBusy(true);
    setFailure(null);
    try {
      setCode((await client.rotateStaffCode(venue.id)).staffCode);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card testID="card-staff-code">
      <Text style={s.big} testID="staff-code" accessibilityLabel={`${o.settings.staffCode}: ${code}`}>{code}</Text>
      {failure ? <Banner kind="error" text={failure} testID="staff-code-error" /> : null}
      <Button
        label={o.settings.rotateCode}
        kind="secondary"
        busy={busy}
        onPress={() =>
          confirmAction({
            title: o.settings.rotateCodeTitle,
            message: o.settings.rotateCodeBody,
            confirmLabel: o.settings.rotateCode,
            onConfirm: rotate,
          })
        }
        testID="staff-code-rotate"
      />
    </Card>
  );
}

function QrCard({ codes: loaded }: { codes: QrCode[] }) {
  const { venue } = useSession();
  const s = useMakeStyles();
  const [codes, patchCode] = usePatched(loaded, qrId);
  const [failure, setFailure] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const rotate = async (code: QrCode) => {
    setBusyId(code.tableId);
    setFailure(null);
    try {
      const next = await client.rotateQrCode(venue.id, code.tableId);
      patchCode(next);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusyId(null);
    }
  };
  return (
    <Card testID="card-qr">
      <Text style={s.meta}>{o.settings.qrHint}</Text>
      {failure ? <Banner kind="error" text={failure} testID="qr-error" /> : null}
      {codes.map((code) => (
        <View key={code.tableId} style={[s.head, s.row]} testID={`qr-${code.tableId}`}>
          <View style={s.headMain}>
            <Text style={s.title}>{code.tableName}</Text>
            <Text style={s.meta}>{code.area}</Text>
            <Text style={s.token} testID={`qr-token-${code.tableId}`}>{code.token}</Text>
          </View>
          <Button
            label={o.settings.qrRotate}
            accessibilityLabel={`${o.settings.qrRotate}: ${code.tableName}`}
            kind="secondary"
            small
            busy={busyId === code.tableId}
            onPress={() =>
              confirmAction({
                title: o.settings.qrRotateTitle(code.tableName),
                message: o.settings.qrRotateBody,
                confirmLabel: o.settings.qrRotate,
                onConfirm: () => rotate(code),
              })
            }
            testID={`qr-rotate-${code.tableId}`}
          />
        </View>
      ))}
    </Card>
  );
}

/** "K7M2QXWA" as "K7M2 QXWA", easier to read out and type. */
const groupCode = (code: string) => code.replace(/(.{4})(?=.)/g, "$1 ");

/** The pairing code, large, with a countdown to `expiresAt` that ticks every second. */
function PairingCodeBox({ pairing }: { pairing: PairingCode }) {
  const s = useMakeStyles();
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
          <Text style={s.title} testID="pairing-countdown">{o.settings.pairingExpiresIn(clock)}</Text>
          <Text style={s.meta}>{o.settings.pairingHint}</Text>
        </>
      ) : (
        <Text style={s.title} testID="pairing-expired">{o.settings.pairingExpired}</Text>
      )}
    </View>
  );
}

function StationCard({ stations: loaded, isOwner }: { stations: Station[]; isOwner: boolean }) {
  const { venue } = useSession();
  const p = usePalette();
  const s = useMakeStyles();
  const now = useNow();
  const [stations, patchStation] = usePatched(loaded, stationId);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const create = async () => {
    setCreating(true);
    setFailure(null);
    try {
      setPairing(await client.createPairingCode(venue.id));
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setCreating(false);
    }
  };
  const revoke = async (station: Station) => {
    setFailure(null);
    try {
      const next = await client.revokeStation(venue.id, station.id);
      patchStation(next);
    } catch (error) {
      setFailure(errorMessage(error));
    }
  };
  const statusColor = { online: p.okInk, stale: p.warnInk, revoked: p.muted } as const;
  return (
    <Card testID="card-station">
      {isOwner ? (
        <>
          {pairing ? <PairingCodeBox pairing={pairing} /> : null}
          <Button label={o.settings.pairingCreate} busy={creating} onPress={() => void create()} testID="pairing-create" />
        </>
      ) : (
        <Text style={s.meta} testID="station-owner-only">{o.common.ownerOnly}</Text>
      )}
      {failure ? <Banner kind="error" text={failure} testID="station-error" /> : null}
      {stations.length === 0 ? <Text style={s.meta} testID="stations-empty">{o.settings.stationsEmpty}</Text> : null}
      {stations.map((station) => (
        <View key={station.id} style={s.row} testID={`station-${station.id}`}>
          <View style={s.head}>
            <View style={s.headMain}>
              <Text style={s.title}>{station.name}</Text>
              <Text style={s.meta}>
                {station.lastSeen ? o.settings.stationSeen(formatAge(station.lastSeen, now)) : o.alerts.neverSeen}
              </Text>
            </View>
            <Text style={[s.tag, { color: statusColor[station.status] }]} testID={`station-status-${station.id}`}>
              {o.settings.stationStatus[station.status]}
            </Text>
          </View>
          {isOwner && station.status !== "revoked" ? (
            <Button
              label={o.settings.revoke}
              accessibilityLabel={`${o.settings.revoke}: ${station.name}`}
              kind="danger"
              small
              onPress={() =>
                confirmAction({
                  title: o.settings.revokeTitle(station.name),
                  message: o.settings.revokeBody,
                  confirmLabel: o.settings.revoke,
                  onConfirm: () => revoke(station),
                })
              }
              testID={`station-revoke-${station.id}`}
            />
          ) : null}
        </View>
      ))}
    </Card>
  );
}

function useMakeStyles() {
  const p = usePalette();
  return useMemo(() => makeStyles(p), [p]);
}

/**
 * Settings: venue name and languages, escalation thresholds (minutes, back to the default per priority), the staff
 * code, the QR codes and the stations. Pairing codes and revoking a station are the owner's; a manager sees the
 * station list and nothing to press.
 */
export default function SettingsScreen() {
  const p = usePalette();
  const s = useMakeStyles();
  const { venue } = useSession();
  const isOwner = isOwnerRole(venue.role);
  const data = useRemote(async () => {
    const [settings, qr, stations] = await Promise.all([
      client.getSettings(venue.id),
      client.listQrCodes(venue.id),
      client.listStations(venue.id),
    ]);
    return { settings, qr, stations };
  });

  if (data.status === "loading") return <LoadingView testID="settings-loading" label={o.common.loading} />;
  if (data.status === "error" || !data.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="settings-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void data.retry()}
        />
      </View>
    );
  }
  const { settings, qr, stations } = data.data;
  return (
    <View style={s.screen}>
      <ConnectionBanner />
      <ScrollView
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={data.refreshing} onRefresh={() => void data.refresh()} tintColor={p.brand} />
        }
      >
        {data.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        <SectionTitle>{o.settings.venue}</SectionTitle>
        <VenueCard settings={settings} />
        <SectionTitle>{o.settings.escalation}</SectionTitle>
        <EscalationCard settings={settings} />
        <SectionTitle>{o.settings.staffCode}</SectionTitle>
        <StaffCodeCard code={settings.staffCode} />
        <SectionTitle>{o.settings.qr}</SectionTitle>
        <QrCard codes={qr} />
        <SectionTitle>{o.settings.station}</SectionTitle>
        <StationCard stations={stations} isOwner={isOwner} />
      </ScrollView>
    </View>
  );
}
