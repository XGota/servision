import { useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import type { AdminVenueDetail, PairingCode } from "@servision/api-client";
import { client } from "../../api.ts";
import { LoadingView, StatusView } from "../../components/StatusViews.tsx";
import { PairingCodeBox, StationPill } from "../../components/OpsParts.tsx";
import { Banner, Button, Card, SectionTitle } from "../../components/ui.tsx";
import { opsErrorMessage } from "../../ops/errors.ts";
import { ops } from "../../i18n/ops.ts";
import { o } from "../../i18n/owner.ts";
import { formatAge, t } from "../../i18n/strings.ts";
import { space, type, usePalette, type Palette } from "../../theme.ts";
import { useNow } from "../../useNow.ts";
import { useRemote } from "../../useRemote.ts";
import { describe } from "./IncidentsScreen.tsx";
import { MenuImportCard } from "./MenuImportCard.tsx";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.md, paddingBottom: space.xl },
    title: { fontSize: 26, fontWeight: "800", color: p.ink },
    line: { ...type.body, color: p.ink },
    meta: { ...type.meta, color: p.muted },
    row: { flexDirection: "row", alignItems: "center", gap: space.sm, justifyContent: "space-between" },
    rowMain: { flex: 1, gap: 2 },
    name: { fontSize: 16, fontWeight: "700", color: p.ink },
    counts: { flexDirection: "row", gap: space.lg, flexWrap: "wrap" },
    count: { fontSize: 16, fontWeight: "700", color: p.ink },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

function Summary({ venue }: { venue: AdminVenueDetail }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  return (
    <Card testID="venue-summary">
      <Text style={s.title} accessibilityRole="header">
        {venue.name}
      </Text>
      <Text style={s.meta}>
        {ops.venues.code(venue.staffCode)} · {ops.detail.lifecycle}: {venue.lifecycle} · {ops.detail.timezone}: {venue.timezone}
      </Text>
      <View style={s.counts}>
        <Text style={s.count} testID="venue-tables">{ops.detail.tables(venue.tables)}</Text>
        <Text style={s.count} testID="venue-menu-items">{ops.detail.menuItems(venue.menuItems)}</Text>
      </View>
      <Text style={s.meta}>
        {venue.lastActivity ? ops.venues.active(formatAge(venue.lastActivity, now)) : ops.venues.noActivity}
      </Text>
    </Card>
  );
}

function Members({ venue }: { venue: AdminVenueDetail }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  return (
    <Card testID="venue-members">
      <SectionTitle>{ops.detail.members}</SectionTitle>
      {venue.members.map((member) => (
        <View key={member.userId} style={s.row} testID={`member-${member.userId}`}>
          <View style={s.rowMain}>
            <Text style={s.name}>{member.displayName}</Text>
            <Text style={s.meta}>
              {t.account.role[member.role]}
              {member.email ? ` · ${member.email}` : ""}
              {member.disabled ? ` · ${ops.detail.disabled}` : ""}
            </Text>
          </View>
        </View>
      ))}
    </Card>
  );
}

function Stations({ venue }: { venue: AdminVenueDetail }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  return (
    <Card testID="venue-stations">
      <SectionTitle>{ops.detail.stations}</SectionTitle>
      {venue.stations.length === 0 ? <Text style={s.meta}>{ops.detail.noStations}</Text> : null}
      {venue.stations.map((station) => (
        <View key={station.id} style={s.row} testID={`station-${station.id}`}>
          <View style={s.rowMain}>
            <Text style={s.name}>{station.name}</Text>
            <Text style={s.meta}>
              {station.lastSeen === null ? o.alerts.neverSeen : o.settings.stationSeen(formatAge(station.lastSeen, now))}
            </Text>
          </View>
          <StationPill status={station.status} />
        </View>
      ))}
    </Card>
  );
}

function Incidents({ venue }: { venue: AdminVenueDetail }) {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  return (
    <Card testID="venue-incidents">
      <SectionTitle>{ops.detail.incidents}</SectionTitle>
      {venue.incidents.length === 0 ? <Text style={s.meta}>{ops.detail.noIncidents}</Text> : null}
      {venue.incidents.map((incident, index) => (
        <View key={`${incident.kind}:${index}`} style={s.row}>
          <View style={s.rowMain}>
            <Text style={s.name}>{ops.incidents.kinds[incident.kind]}</Text>
            <Text style={s.meta}>{describe(incident)}</Text>
          </View>
          <Text style={s.meta}>{formatAge(incident.since, now)}</Text>
        </View>
      ))}
    </Card>
  );
}

/** The pairing code is created here (the station exchanges it within 15 minutes); the new code replaces the shown one. */
function PairingCard({ venueId }: { venueId: string }) {
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const create = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setPairing(await client.adminCreatePairingCode(venueId));
    } catch (error) {
      setProblem(opsErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card testID="venue-actions">
      <SectionTitle>{ops.detail.actions}</SectionTitle>
      {pairing ? <PairingCodeBox pairing={pairing} /> : null}
      {problem ? <Banner kind="error" text={problem} testID="pairing-problem" /> : null}
      <Button label={ops.detail.pairingCreate} busy={busy} onPress={() => void create()} testID="pairing-create" />
    </Card>
  );
}

/** One venue for support: who runs it, what is set up, which stations are paired, what is wrong. And the two actions. */
export default function VenueDetailScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { id } = useLocalSearchParams<{ id: string }>();
  const venueId = String(id);
  const venue = useRemote(() => client.adminGetVenue(venueId));

  if (venue.status === "loading") return <LoadingView testID="venue-loading" label={o.common.loading} />;
  if (venue.status === "error" || !venue.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="venue-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void venue.retry()}
        />
      </View>
    );
  }
  return (
    <View style={s.screen}>
      <Stack.Screen options={{ title: venue.data.name }} />
      <ScrollView
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={venue.refreshing} onRefresh={() => void venue.refresh()} tintColor={p.brand} />}
      >
        {venue.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        <Summary venue={venue.data} />
        <Incidents venue={venue.data} />
        <Members venue={venue.data} />
        <Stations venue={venue.data} />
        <PairingCard venueId={venueId} />
        <MenuImportCard venueId={venueId} onApplied={() => void venue.reload()} />
      </ScrollView>
    </View>
  );
}
