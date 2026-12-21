import { useMemo } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import type { Incident, IncidentKind } from "@servision/api-client";
import { client } from "../../api.ts";
import { LoadingView, StatusView } from "../../components/StatusViews.tsx";
import { SectionTitle } from "../../components/ui.tsx";
import { ops } from "../../i18n/ops.ts";
import { o } from "../../i18n/owner.ts";
import { formatAge, t } from "../../i18n/strings.ts";
import { radius, space, type, usePalette, type Palette } from "../../theme.ts";
import { useNow } from "../../useNow.ts";
import { useRemote } from "../../useRemote.ts";

/** Most urgent first: a guest waiting, a table stuck, then a station that went quiet. */
export const KIND_ORDER: readonly IncidentKind[] = ["task_escalated", "table_stuck", "station_offline"];

const ICONS: Record<IncidentKind, "alarm" | "hourglass" | "hardware-chip"> = {
  task_escalated: "alarm",
  table_stuck: "hourglass",
  station_offline: "hardware-chip",
};

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.sm, paddingBottom: space.xl },
    pulse: { flexDirection: "row", gap: space.sm, paddingBottom: space.xs },
    chip: {
      flex: 1,
      padding: space.sm + 2,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.surface,
    },
    chipBad: { borderColor: p.crit },
    chipCount: { fontSize: 22, fontWeight: "800", color: p.ink, fontVariant: ["tabular-nums"] },
    chipLabel: { fontSize: 12, fontWeight: "600", color: p.muted },
    group: { marginTop: space.sm, marginLeft: 4 },
    row: {
      minHeight: 68,
      backgroundColor: p.surface,
      borderRadius: 18,
      borderWidth: 1.5,
      borderColor: p.line,
      paddingVertical: space.md,
      paddingLeft: space.md,
      paddingRight: space.md,
      flexDirection: "row",
      alignItems: "center",
      gap: space.md,
    },
    tile: {
      width: 46,
      height: 46,
      borderRadius: radius.md,
      borderWidth: 2,
      alignItems: "center",
      justifyContent: "center",
    },
    main: { flex: 1, gap: 2 },
    title: { fontSize: 17, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted },
    age: { ...type.meta, color: p.muted, fontFamily: "Courier", textAlign: "right" },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** One line on what happened, from the incident's details (backend/README.md "Incidents"). */
export function describe(incident: Incident): string {
  const d = incident.details;
  const text = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : "");
  const num = (key: string) => (typeof d[key] === "number" ? (d[key] as number) : 0);
  switch (incident.kind) {
    case "task_escalated": {
      const type = text("type") as keyof typeof t.taskType;
      return ops.incidents.escalated(text("tableName"), t.taskType[type] ?? text("type"), num("escalationLevel"));
    }
    case "table_stuck": {
      const state = text("state") as keyof typeof t.tableState;
      return ops.incidents.stuck(text("tableName"), t.tableState[state] ?? text("state"), num("minutes"));
    }
    case "station_offline":
      return ops.incidents.offline(text("name"), num("minutes"));
  }
}

/**
 * Home of Servision Ops: the queue of what needs a person now, across all venues, after the admin prototype v3
 * "Triage desk": a pulse of counts, then groups by kind with the oldest first and its age on the right. A tap
 * opens the venue. The backend derives the list on every call, so there is nothing to acknowledge here.
 */
export default function IncidentsScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const router = useRouter();
  const incidents = useRemote(() => client.adminListIncidents());

  if (incidents.status === "loading") return <LoadingView testID="incidents-loading" label={o.common.loading} />;
  if (incidents.status === "error" || !incidents.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="incidents-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void incidents.retry()}
        />
      </View>
    );
  }

  const list = incidents.data;
  const byKind = (kind: IncidentKind) => list.filter((i) => i.kind === kind);
  return (
    <View style={s.screen}>
      <ScrollView
        contentContainerStyle={[s.content, list.length === 0 && { flexGrow: 1 }]}
        refreshControl={
          <RefreshControl refreshing={incidents.refreshing} onRefresh={() => void incidents.refresh()} tintColor={p.brand} />
        }
      >
        {incidents.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        {list.length === 0 ? (
          <StatusView testID="incidents-empty" title={ops.incidents.emptyTitle} hint={ops.incidents.emptyHint} />
        ) : (
          <>
            <View style={s.pulse} testID="incidents-pulse">
              {KIND_ORDER.map((kind) => {
                const n = byKind(kind).length;
                return (
                  <View key={kind} style={[s.chip, n > 0 && s.chipBad]} testID={`pulse-${kind}`}>
                    <Text style={s.chipCount}>{n}</Text>
                    <Text style={s.chipLabel}>{ops.incidents.kinds[kind]}</Text>
                  </View>
                );
              })}
            </View>
            {KIND_ORDER.map((kind) => {
              const rows = byKind(kind);
              if (rows.length === 0) return null;
              const color = kind === "station_offline" ? p.warn : p.crit;
              return (
                <View key={kind} style={{ gap: space.sm }} testID={`incident-group-${kind}`}>
                  <View style={s.group}>
                    <SectionTitle>{`${ops.incidents.kinds[kind]} · ${rows.length}`}</SectionTitle>
                  </View>
                  {rows.map((incident, index) => (
                    <Pressable
                      key={`${incident.venueId}:${kind}:${index}`}
                      accessibilityRole="button"
                      accessibilityLabel={`${incident.venueName}. ${describe(incident)}`}
                      testID={`incident-${kind}-${index}`}
                      onPress={() => router.navigate({ pathname: "/venues/[id]", params: { id: incident.venueId } })}
                      style={s.row}
                    >
                      <View style={[s.tile, { borderColor: color, backgroundColor: color + p.tint }]}>
                        <Ionicons name={ICONS[kind]} size={22} color={color} />
                      </View>
                      <View style={s.main}>
                        <Text style={s.title}>{incident.venueName}</Text>
                        <Text style={s.meta}>{describe(incident)}</Text>
                      </View>
                      <Text style={s.age}>{formatAge(incident.since, now)}</Text>
                    </Pressable>
                  ))}
                </View>
              );
            })}
          </>
        )}
      </ScrollView>
    </View>
  );
}
