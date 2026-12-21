import { useMemo } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import type { TodaySummary } from "@servision/api-client";
import { client } from "../api.ts";
import { useSession } from "../auth/AuthProvider.tsx";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { o } from "../i18n/owner.ts";
import { formatEuro } from "../money.ts";
import { radius, space, type, usePalette, type Palette } from "../theme.ts";
import { useReloadOnReconnect, useReloadOnVenueEvents, useRemote } from "../useRemote.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.md, paddingBottom: space.xl },
    date: { ...type.meta, color: p.muted, marginLeft: 4 },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: space.md },
    card: {
      flexGrow: 1,
      flexBasis: "45%",
      backgroundColor: p.surface,
      borderRadius: radius.lg,
      borderWidth: 1.5,
      borderColor: p.line,
      padding: space.lg,
      gap: 4,
    },
    wide: { flexBasis: "100%" },
    value: { fontSize: 32, fontWeight: "800", color: p.ink },
    label: { ...type.meta, fontWeight: "700", color: p.muted },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** "2026-10-31" as "31.10.2026". */
function dateText(date: string): string {
  const [y, m, d] = date.split("-");
  return y && m && d ? `${d}.${m}.${y}` : date;
}

function secondsText(seconds: number | null): string {
  return seconds === null ? o.today.noData : o.today.seconds(seconds);
}

/** The day's numbers, from the venue's Today endpoint; they reload on focus and shortly after task events. */
export default function TodayScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { venue } = useSession();
  const today = useRemote(() => client.getToday(venue.id));
  useReloadOnVenueEvents(["task.upserted", "task.removed"], today.reload);
  useReloadOnReconnect(today.reload);

  if (today.status === "loading") return <LoadingView testID="today-loading" label={o.common.loading} />;
  if (today.status === "error" || !today.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="today-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void today.retry()}
        />
      </View>
    );
  }

  const d: TodaySummary = today.data;
  const cards: { key: string; label: string; value: string; wide?: boolean }[] = [
    { key: "revenue", label: o.today.revenue, value: formatEuro(d.revenueE4), wide: true },
    { key: "orders", label: o.today.orders, value: String(d.orders) },
    { key: "items", label: o.today.items, value: String(d.items) },
    { key: "guestCalls", label: o.today.guestCalls, value: String(d.guestCalls) },
    { key: "billRequests", label: o.today.billRequests, value: String(d.billRequests) },
    { key: "medianAccept", label: o.today.medianAccept, value: secondsText(d.timeToAccept.medianSeconds) },
    { key: "p90Accept", label: o.today.p90Accept, value: secondsText(d.timeToAccept.p90Seconds) },
    { key: "escalations", label: o.today.escalations, value: String(d.escalations) },
    { key: "tablesTurned", label: o.today.tablesTurned, value: String(d.tablesTurned) },
  ];
  return (
    <View style={s.screen}>
      <ConnectionBanner />
      <ScrollView
        contentContainerStyle={s.content}
        refreshControl={
          <RefreshControl refreshing={today.refreshing} onRefresh={() => void today.refresh()} tintColor={p.brand} />
        }
      >
        {today.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        <Text style={s.date}>{o.today.date(dateText(d.date))}</Text>
        <View style={s.grid}>
          {cards.map((card) => (
            <View key={card.key} style={[s.card, card.wide && s.wide]} testID={`kpi-${card.key}`}>
              <Text style={s.value} accessibilityLabel={`${card.label}: ${card.value}`}>{card.value}</Text>
              <Text style={s.label}>{card.label}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}
