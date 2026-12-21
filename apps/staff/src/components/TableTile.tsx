import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Table } from "@servision/api-client";
import { formatAge, t } from "../i18n/strings.ts";
import { radius, tinted, type, usePalette, type Palette } from "../theme.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    tile: {
      borderRadius: radius.lg,
      borderWidth: 2,
      padding: 10,
      minHeight: 104,
      justifyContent: "space-between",
    },
    name: { ...type.cardTitle, fontSize: 28, color: p.ink },
    seats: { ...type.meta, color: p.muted },
    badge: {
      alignSelf: "flex-start",
      maxWidth: "100%",
      borderRadius: radius.pill,
      borderWidth: 1.5,
      paddingHorizontal: 8,
      paddingVertical: 2,
      backgroundColor: p.surface,
    },
    badgeText: { fontSize: 12, fontWeight: "700", color: p.ink },
    since: { ...type.meta, color: p.muted },
  });
}

/** A table tile: name, seats, and the state as a coloured outline plus a text badge (never colour alone). */
export function TableTile(props: { table: Table; now: number; width: number; onPress?: (table: Table) => void }) {
  const { table, now, width, onPress } = props;
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const color = p.state[table.state];
  return (
    <Pressable
      testID={`table-${table.id}`}
      accessible
      accessibilityRole={onPress ? "button" : undefined}
      disabled={!onPress}
      onPress={() => onPress?.(table)}
      accessibilityLabel={`${table.name}, ${t.tableState[table.state]}`}
      style={[
        s.tile,
        {
          width,
          backgroundColor: tinted(color, p),
          borderColor: color,
          borderStyle: table.state === "away" ? "dashed" : "solid",
        },
      ]}
    >
      <View>
        <Text style={s.name}>{table.name}</Text>
        <Text style={s.seats}>{t.floor.seats(table.seats)}</Text>
      </View>
      <View style={[s.badge, { borderColor: color }]}>
        <Text style={s.badgeText} numberOfLines={2}>{t.tableState[table.state]}</Text>
      </View>
      <Text style={s.since}>{formatAge(table.since, now)}</Text>
    </Pressable>
  );
}
