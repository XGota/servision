import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import type { AdminVenueSummary } from "@servision/api-client";
import { client } from "../../api.ts";
import { LoadingView, StatusView } from "../../components/StatusViews.tsx";
import { ops } from "../../i18n/ops.ts";
import { o } from "../../i18n/owner.ts";
import { formatAge } from "../../i18n/strings.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../../theme.ts";
import { useNow } from "../../useNow.ts";
import { useRemote } from "../../useRemote.ts";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    content: { padding: space.md, gap: space.sm, paddingBottom: space.xl },
    search: {
      minHeight: touch,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.surface,
      paddingHorizontal: space.md,
      fontSize: 17,
      color: p.ink,
    },
    card: {
      backgroundColor: p.surface,
      borderRadius: 18,
      borderWidth: 1.5,
      borderColor: p.line,
      padding: space.md,
      gap: 4,
    },
    cardBad: { borderColor: p.crit },
    head: { flexDirection: "row", alignItems: "center", gap: space.sm },
    title: { flex: 1, fontSize: 18, fontWeight: "700", color: p.ink },
    badge: { paddingHorizontal: space.sm, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: p.crit },
    badgeText: { color: p.onCrit, ...type.badge },
    meta: { ...type.meta, color: p.muted },
    stale: { ...type.meta, color: p.muted, textAlign: "center" },
  });
}

/** Case-insensitive match on the name, the staff code and the owners' names and e-mails. */
export function matchesVenue(venue: AdminVenueSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [venue.name, venue.staffCode, ...venue.owners.flatMap((owner) => [owner.displayName, owner.email])];
  return haystack.some((text) => text.toLowerCase().includes(q));
}

/** Venues, by name, with a search (v1's lookups). A card opens the venue's detail. */
export default function VenuesScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const router = useRouter();
  const venues = useRemote(() => client.adminListVenues());
  const [query, setQuery] = useState("");

  if (venues.status === "loading") return <LoadingView testID="venues-loading" label={o.common.loading} />;
  if (venues.status === "error" || !venues.data) {
    return (
      <View style={s.screen}>
        <StatusView
          testID="venues-error"
          title={o.common.errorTitle}
          hint={o.common.errorHint}
          actionLabel={o.common.retry}
          onAction={() => void venues.retry()}
        />
      </View>
    );
  }

  const shown = venues.data.filter((venue) => matchesVenue(venue, query));
  return (
    <View style={s.screen}>
      <ScrollView
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={venues.refreshing} onRefresh={() => void venues.refresh()} tintColor={p.brand} />}
      >
        {venues.stale ? <Text style={s.stale}>{o.common.refreshFailed}</Text> : null}
        <TextInput
          style={s.search}
          value={query}
          onChangeText={setQuery}
          placeholder={ops.venues.search}
          placeholderTextColor={p.muted}
          accessibilityLabel={ops.venues.search}
          testID="venue-search"
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
        />
        {venues.data.length === 0 ? (
          <StatusView testID="venues-empty" title={ops.venues.emptyTitle} />
        ) : shown.length === 0 ? (
          <StatusView testID="venues-no-match" title={ops.venues.noMatch} />
        ) : (
          shown.map((venue) => {
            const { online, stale, revoked } = venue.stations;
            return (
              <Pressable
                key={venue.id}
                accessibilityRole="button"
                accessibilityLabel={venue.name}
                testID={`venue-${venue.id}`}
                onPress={() => router.push({ pathname: "/venues/[id]", params: { id: venue.id } })}
                style={[s.card, venue.openIncidents > 0 && s.cardBad]}
              >
                <View style={s.head}>
                  <Text style={s.title}>{venue.name}</Text>
                  {venue.openIncidents > 0 ? (
                    <View style={s.badge}>
                      <Text style={s.badgeText}>{ops.venues.openIncidents(venue.openIncidents)}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={s.meta}>
                  {ops.venues.code(venue.staffCode)} · {venue.lifecycle}
                </Text>
                <Text style={s.meta}>{venue.owners.map((owner) => owner.displayName).join(", ")}</Text>
                <Text style={s.meta}>
                  {online + stale + revoked === 0 ? ops.venues.noStations : ops.venues.stations(online, stale, revoked)}
                </Text>
                <Text style={s.meta}>
                  {venue.lastActivity ? ops.venues.active(formatAge(venue.lastActivity, now)) : ops.venues.noActivity}
                </Text>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}
