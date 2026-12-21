import { useMemo } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import type { Station, StationStatus } from "@servision/api-client";
import { client } from "../../api.ts";
import { StationPill } from "../../components/OpsParts.tsx";
import { LoadingView, StatusView } from "../../components/StatusViews.tsx";
import { ops } from "../../i18n/ops.ts";
import { o } from "../../i18n/owner.ts";
import { formatAge } from "../../i18n/strings.ts";
import { space, type, usePalette, type Palette } from "../../theme.ts";
import { useNow } from "../../useNow.ts";
import { useRemote } from "../../useRemote.ts";

interface Row {
  venueId: string;
  venueName: string;
  station: Station;
}

interface Loaded {
  rows: Row[];
  /** Some venue could not be read, so the list may lack its stations. */
  partial: boolean;
}

/** Not seen first, then online, then revoked (what needs a look comes first), then by venue and name. */
const STATUS_ORDER: Record<StationStatus, number> = { stale: 0, online: 1, revoked: 2 };

async function loadStations(): Promise<Loaded> {
  const venues = await client.adminListVenues();
  const withStations = venues.filter((v) => v.stations.online + v.stations.stale + v.stations.revoked > 0);
  // One read per venue that has stations: fine for tens of venues, and failures only leave that venue out.
  const details = await Promise.allSettled(withStations.map((v) => client.adminGetVenue(v.id)));
  const rows: Row[] = [];
  let partial = false;
  details.forEach((result) => {
    if (result.status === "rejected") {
      partial = true;
      return;
    }
    const venue = result.value;
    for (const station of venue.stations) rows.push({ venueId: venue.id, venueName: venue.name, station });
  });
  rows.sort(
    (a, b) =>
      STATUS_ORDER[a.station.status] - STATUS_ORDER[b.station.status] ||
      a.venueName.localeCompare(b.venueName) ||
      a.station.name.localeCompare(b.station.name),
  );
  return { rows, partial };
}

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.sm, paddingBottom: space.xl },
    row: {
      minHeight: 64,
      backgroundColor: p.surface,
      borderRadius: 18,
      borderWidth: 1.5,
      borderColor: p.line,
      padding: space.md,
      flexDirection: "row",
      alignItems: "center",
      gap: space.md,
    },
    main: { flex: 1, gap: 2 },
    title: { fontSize: 17, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** Paired stations across all venues, the ones not seen first. A row opens its venue, where pairing is done. */
export default function StationsScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const router = useRouter();
  const stations = useRemote(loadStations);

  if (stations.status === "loading") return <LoadingView testID="stations-loading" label={o.common.loading} />;
  if (stations.status === "error" || !stations.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="stations-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void stations.retry()}
        />
      </View>
    );
  }

  const { rows, partial } = stations.data;
  return (
    <View style={s.screen}>
      <ScrollView
        contentContainerStyle={[s.content, rows.length === 0 && { flexGrow: 1 }]}
        refreshControl={
          <RefreshControl refreshing={stations.refreshing} onRefresh={() => void stations.refresh()} tintColor={p.brand} />
        }
      >
        {stations.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        {partial ? <Text style={s.stale} testID="stations-partial">{ops.stations.partial}</Text> : null}
        {rows.length === 0 ? (
          <StatusView testID="stations-empty" title={ops.stations.emptyTitle} hint={ops.stations.emptyHint} />
        ) : (
          rows.map(({ venueId, venueName, station }) => (
            <Pressable
              key={station.id}
              accessibilityRole="button"
              accessibilityLabel={`${station.name}, ${venueName}`}
              testID={`station-row-${station.id}`}
              onPress={() => router.navigate({ pathname: "/venues/[id]", params: { id: venueId } })}
              style={s.row}
            >
              <View style={s.main}>
                <Text style={s.title}>{station.name}</Text>
                <Text style={s.meta}>
                  {venueName} ·{" "}
                  {station.lastSeen === null ? o.alerts.neverSeen : o.settings.stationSeen(formatAge(station.lastSeen, now))}
                </Text>
              </View>
              <StationPill status={station.status} />
            </Pressable>
          ))
        )}
      </ScrollView>
    </View>
  );
}
