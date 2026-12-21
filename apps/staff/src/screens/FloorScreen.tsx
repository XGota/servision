import { useEffect, useMemo, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import type { Table } from "@servision/api-client";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { TableSheet } from "../components/TableSheet.tsx";
import { TableTile } from "../components/TableTile.tsx";
import { t } from "../i18n/strings.ts";
import { useLive, useLiveStore } from "../live/LiveProvider.tsx";
import { radius, space, type, usePalette, type Palette } from "../theme.ts";
import { useNow } from "../useNow.ts";

const COLUMNS = 3;
const GAP = space.sm;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, paddingBottom: space.xl, gap: space.lg },
    areaHead: { flexDirection: "row", alignItems: "center", gap: space.sm, marginBottom: space.sm, marginLeft: 4 },
    areaName: { fontSize: 18, fontWeight: "700", color: p.ink },
    count: {
      ...type.meta,
      color: p.muted,
      backgroundColor: p.surface2,
      borderRadius: radius.pill,
      paddingHorizontal: 9,
      paddingVertical: 2,
      overflow: "hidden",
    },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** Tables in the order the API returns them (by area, then table), grouped under their area. */
export function groupByArea(tables: readonly Table[]): { areaId: string; area: string; tables: Table[] }[] {
  const groups: { areaId: string; area: string; tables: Table[] }[] = [];
  for (const table of tables) {
    let group = groups.find((g) => g.areaId === table.areaId);
    if (!group) {
      group = { areaId: table.areaId, area: table.area, tables: [] };
      groups.push(group);
    }
    group.tables.push(table);
  }
  return groups;
}

/**
 * The Floor: the venue's tables as a grid grouped by area, coloured by state. A tap opens the table's sheet
 * (state, time in state, open tasks; the owner and managers also get the state override).
 * `requestedTableId` opens a table's sheet from outside (an Alerts deep link); `onRequestHandled` then clears it.
 */
export default function FloorScreen(props: {
  canOverride?: boolean;
  requestedTableId?: string | null;
  onRequestHandled?: () => void;
}) {
  const { canOverride = false, requestedTableId = null, onRequestHandled } = props;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    if (requestedTableId) {
      setSelectedId(requestedTableId);
      onRequestHandled?.();
    }
  }, [requestedTableId, onRequestHandled]);
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const { width } = useWindowDimensions();
  const store = useLiveStore();
  const { tables: data, tablesStatus: status, tablesStale: stale, tablesRefreshing: refreshing } = useLive();

  if (status === "loading") {
    return <LoadingView testID="floor-loading" label={t.floor.loading} />;
  }
  if (status === "error") {
    return (
      <View style={s.screen}>
        <StatusView
          testID="floor-error"
          title={t.floor.errorTitle}
          hint={t.floor.errorHint}
          actionLabel={t.floor.retry}
          onAction={() => void store.retryTables()}
        />
      </View>
    );
  }

  const tileWidth = Math.floor((width - 2 * space.md - (COLUMNS - 1) * GAP) / COLUMNS);
  const groups = groupByArea(data);

  return (
    <View style={s.screen}>
      <ConnectionBanner />
      <ScrollView
        style={s.screen}
        contentContainerStyle={[s.content, data.length === 0 && { flexGrow: 1 }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void store.refreshTables()} tintColor={p.brand} />
        }
      >
        {stale ? <Text style={s.stale}>{t.inbox.refreshFailed}</Text> : null}
        {groups.length === 0 ? <StatusView testID="floor-empty" title={t.floor.emptyTitle} /> : null}
        {groups.map((group) => (
          <View key={group.areaId} testID={`area-${group.area}`}>
            <View style={s.areaHead}>
              <Text style={s.areaName} accessibilityRole="header">{group.area}</Text>
              <Text style={s.count}>{t.floor.tables(group.tables.length)}</Text>
            </View>
            <View style={s.grid}>
              {group.tables.map((table) => (
                <TableTile key={table.id} table={table} now={now} width={tileWidth} onPress={(x) => setSelectedId(x.id)} />
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
      <TableSheet tableId={selectedId} canOverride={canOverride} onClose={() => setSelectedId(null)} />
    </View>
  );
}
