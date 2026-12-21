import { useMemo } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { client } from "../api.ts";
import { useSession } from "../auth/AuthProvider.tsx";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { SectionTitle } from "../components/ui.tsx";
import { o } from "../i18n/owner.ts";
import { formatAge, t } from "../i18n/strings.ts";
import { radius, space, tinted, type, usePalette, type Palette } from "../theme.ts";
import { useNow } from "../useNow.ts";
import { useReloadOnReconnect, useReloadOnVenueEvents, useRemote } from "../useRemote.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.sm, paddingBottom: space.xl },
    group: { marginTop: space.sm, marginLeft: 4 },
    row: {
      minHeight: 64,
      backgroundColor: p.surface,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderColor: p.line,
      padding: space.md,
      flexDirection: "row",
      alignItems: "center",
      gap: space.md,
    },
    rowEscalated: { borderColor: p.crit },
    tile: {
      minWidth: 56,
      height: 56,
      paddingHorizontal: 6,
      borderRadius: 14,
      borderWidth: 2,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: p.surface2,
      borderColor: p.line,
    },
    tileText: { ...type.cardTitle, fontSize: 22, color: p.ink },
    main: { flex: 1, gap: 2 },
    title: { fontSize: 17, fontWeight: "700", color: p.ink },
    meta: { ...type.meta, color: p.muted },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/**
 * What needs the owner now: escalated tasks, tables stuck on the bill or on clearing, stations that stopped
 * reporting. A table row (or the table of an escalated task) opens that table's sheet on the Floor.
 */
export default function AlertsScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const router = useRouter();
  const { venue } = useSession();
  const alerts = useRemote(() => client.getAlerts(venue.id));
  useReloadOnVenueEvents(["task.upserted", "task.removed", "table.updated"], alerts.reload);
  useReloadOnReconnect(alerts.reload);

  if (alerts.status === "loading") return <LoadingView testID="alerts-loading" label={o.common.loading} />;
  if (alerts.status === "error" || !alerts.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="alerts-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void alerts.retry()}
        />
      </View>
    );
  }

  const { escalatedTasks, tables, stations } = alerts.data;
  const openTable = (tableId: string) => router.navigate({ pathname: "/floor", params: { table: tableId } });
  const empty = escalatedTasks.length + tables.length + stations.length === 0;

  return (
    <View style={s.screen}>
      <ConnectionBanner />
      <ScrollView
        contentContainerStyle={[s.content, empty && { flexGrow: 1 }]}
        refreshControl={
          <RefreshControl refreshing={alerts.refreshing} onRefresh={() => void alerts.refresh()} tintColor={p.brand} />
        }
      >
        {alerts.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        {empty ? <StatusView testID="alerts-empty" title={o.alerts.emptyTitle} hint={o.alerts.emptyHint} /> : null}

        {escalatedTasks.length > 0 ? (
          <View style={s.group}>
            <SectionTitle>{o.alerts.escalated}</SectionTitle>
          </View>
        ) : null}
        {escalatedTasks.map((task) => (
          <Pressable
            key={task.id}
            accessibilityRole="button"
            accessibilityLabel={`${task.tableName}, ${t.taskType[task.type]}. ${o.alerts.openTable(task.tableName)}`}
            testID={`alert-task-${task.id}`}
            onPress={() => openTable(task.tableId)}
            style={[s.row, s.rowEscalated]}
          >
            <View style={s.tile}>
              <Text style={s.tileText}>{task.tableName}</Text>
            </View>
            <View style={s.main}>
              <Text style={s.title}>{t.taskType[task.type]}</Text>
              <Text style={s.meta}>
                {t.priority[task.priority]} · {formatAge(task.createdAt, now)} · {t.inbox.escalated(task.escalationLevel)}
              </Text>
            </View>
          </Pressable>
        ))}

        {tables.length > 0 ? (
          <View style={s.group}>
            <SectionTitle>{o.alerts.tables}</SectionTitle>
          </View>
        ) : null}
        {tables.map((table) => (
          <Pressable
            key={table.tableId}
            accessibilityRole="button"
            accessibilityLabel={`${table.tableName}, ${t.tableState[table.state]}. ${o.alerts.openTable(table.tableName)}`}
            testID={`alert-table-${table.tableId}`}
            onPress={() => openTable(table.tableId)}
            style={s.row}
          >
            <View style={[s.tile, { borderColor: p.state[table.state], backgroundColor: tinted(p.state[table.state], p) }]}>
              <Text style={s.tileText}>{table.tableName}</Text>
            </View>
            <View style={s.main}>
              <Text style={s.title}>{t.tableState[table.state]}</Text>
              <Text style={s.meta}>{o.alerts.minutes(table.minutes)}</Text>
            </View>
          </Pressable>
        ))}

        {stations.length > 0 ? (
          <View style={s.group}>
            <SectionTitle>{o.alerts.stations}</SectionTitle>
          </View>
        ) : null}
        {stations.map((station) => (
          <View key={station.id} style={s.row} testID={`alert-station-${station.id}`}>
            <View style={s.main}>
              <Text style={s.title}>{station.name}</Text>
              <Text style={s.meta}>
                {station.lastSeen === null ? o.alerts.neverSeen : o.alerts.stationSeen(station.minutes)}
              </Text>
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
