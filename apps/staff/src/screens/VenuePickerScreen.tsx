import { useMemo } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useAuth } from "../auth/AuthProvider.tsx";
import { t } from "../i18n/strings.ts";
import { radius, space, touch, type, usePalette, type Palette } from "../theme.ts";
import { SignOutLink } from "../components/AccountButton.tsx";

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper, padding: space.xl, gap: space.lg, maxWidth: 480, width: "100%", alignSelf: "center" },
    title: { ...type.title, fontSize: 26, color: p.ink, textAlign: "center", marginTop: space.xl },
    hint: { ...type.body, color: p.muted, textAlign: "center" },
    list: { gap: space.md, paddingVertical: space.md },
    row: {
      minHeight: touch + 16,
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: p.line,
      backgroundColor: p.surface,
      paddingHorizontal: space.lg,
      justifyContent: "center",
    },
    name: { ...type.cardTitle, fontSize: 20, color: p.ink },
    role: { ...type.meta, color: p.muted },
  });
}

/** An owner with several memberships chooses which venue to open. */
export default function VenuePickerScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const { state, selectVenue } = useAuth();
  const memberships = state.status === "signed_in" ? state.me.memberships : [];
  return (
    <View style={s.screen} testID="venue-picker">
      <Text style={s.title} accessibilityRole="header">
        {t.venuePicker.title}
      </Text>
      <Text style={s.hint}>{t.venuePicker.hint}</Text>
      <FlatList
        data={memberships}
        keyExtractor={(m) => m.venueId}
        contentContainerStyle={s.list}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.venueName}
            testID={`venue-${item.venueId}`}
            onPress={() => void selectVenue(item.venueId)}
            style={s.row}
          >
            <Text style={s.name}>{item.venueName}</Text>
            <Text style={s.role}>{t.account.role[item.role]}</Text>
          </Pressable>
        )}
      />
      <SignOutLink />
    </View>
  );
}
