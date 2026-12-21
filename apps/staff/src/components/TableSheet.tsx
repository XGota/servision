import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { TABLE_STATES } from "@servision/domain";
import type { OverrideState } from "@servision/api-client";
import { client } from "../api.ts";
import { formatAge, t } from "../i18n/strings.ts";
import { o } from "../i18n/owner.ts";
import { useLive, useLiveStore } from "../live/LiveProvider.tsx";
import { sortTasks } from "../live/VenueStore.ts";
import { radius, space, tinted, type, usePalette, type Palette } from "../theme.ts";
import { useNow } from "../useNow.ts";
import { Banner, Chip, Sheet } from "./ui.tsx";

/** Everything a table can be set to by hand: all states but `away`, which only the system sets. */
export const OVERRIDE_STATES: readonly OverrideState[] = TABLE_STATES.filter(
  (state): state is OverrideState => state !== "away",
);

function makeStyles(p: Palette) {
  return StyleSheet.create({
    meta: { ...type.body, color: p.muted },
    stateRow: { flexDirection: "row", alignItems: "center", gap: space.md },
    badge: { borderRadius: radius.pill, borderWidth: 1.5, paddingHorizontal: 12, paddingVertical: 4 },
    badgeText: { fontSize: 15, fontWeight: "800", color: p.ink },
    heading: { ...type.meta, fontWeight: "800", color: p.muted, textTransform: "uppercase", letterSpacing: 0.5, marginTop: space.sm },
    value: { ...type.body, fontWeight: "700", color: p.ink },
    task: {
      borderRadius: radius.md,
      borderWidth: 1.5,
      borderColor: p.line,
      padding: space.md,
      gap: 2,
      backgroundColor: p.paper,
    },
    taskEscalated: { borderColor: p.crit },
    taskTitle: { fontSize: 17, fontWeight: "700", color: p.ink },
    taskMeta: { ...type.meta, color: p.muted },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  });
}

/**
 * A table's detail over the Floor: its state and how long it has been in it, the tasks waiting for it (from the
 * live store), and, for the owner and managers, the override picker. The table is read from the store by id so the
 * sheet follows live changes; the override answer is put into the store at once.
 */
export function TableSheet(props: { tableId: string | null; canOverride: boolean; onClose: () => void }) {
  const { tableId, canOverride, onClose } = props;
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const store = useLiveStore();
  const { tables, open, mine } = useLive();
  const [pending, setPending] = useState<OverrideState | null>(null);
  const [failed, setFailed] = useState(false);
  const table = tableId === null ? undefined : tables.find((x) => x.id === tableId);
  const tasks = useMemo(
    () => sortTasks([...open, ...mine].filter((task) => task.tableId === tableId)),
    [open, mine, tableId],
  );

  const close = () => {
    setFailed(false);
    onClose();
  };
  const override = async (state: OverrideState) => {
    if (!table || pending) return;
    setPending(state);
    setFailed(false);
    try {
      store.setTable(await client.overrideTable(table.id, state));
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  };

  const color = table ? p.state[table.state] : p.line;
  return (
    <Sheet visible={table !== undefined} title={table?.name ?? ""} onClose={close} testID="table-sheet">
      {table ? (
        <>
          <Text style={s.meta}>
            {table.area} · {o.sheet.seats(table.seats)}
          </Text>
          <View style={s.stateRow}>
            <View style={[s.badge, { borderColor: color, backgroundColor: tinted(color, p) }]}>
              <Text style={s.badgeText} testID="sheet-state">{t.tableState[table.state]}</Text>
            </View>
          </View>
          <Text style={s.heading}>{o.sheet.timeInState}</Text>
          <Text style={s.value} testID="sheet-age">{formatAge(table.since, now)}</Text>

          <Text style={s.heading}>{o.sheet.tasks}</Text>
          {tasks.length === 0 ? <Text style={s.meta} testID="sheet-no-tasks">{o.sheet.noTasks}</Text> : null}
          {tasks.map((task) => (
            <View
              key={task.id}
              style={[s.task, task.status === "escalated" && s.taskEscalated]}
              testID={`sheet-task-${task.id}`}
            >
              <Text style={s.taskTitle}>{t.taskType[task.type]}</Text>
              <Text style={s.taskMeta}>
                {[
                  t.priority[task.priority],
                  formatAge(task.createdAt, now),
                  task.status === "escalated" ? t.inbox.escalated(task.escalationLevel) : null,
                  task.status === "accepted" ? o.sheet.mine : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          ))}

          {canOverride ? (
            <>
              <Text style={s.heading}>{o.sheet.override}</Text>
              <View style={s.chips}>
                {OVERRIDE_STATES.map((state) => (
                  <Chip
                    key={state}
                    label={t.tableState[state]}
                    selected={table.state === state}
                    disabled={pending !== null}
                    testID={`override-${state}`}
                    onPress={() => void override(state)}
                  />
                ))}
              </View>
              {failed ? <Banner kind="error" text={o.sheet.overrideFailed} testID="override-error" /> : null}
            </>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}
