import { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { Task, TaskPriority } from "@servision/api-client";
import { formatAge, t } from "../i18n/strings.ts";
import { radius, space, type, usePalette, type Palette } from "../theme.ts";

const EDGE_SEGMENTS = 24;

function makeStyles(p: Palette) {
  return StyleSheet.create({
    card: {
      marginHorizontal: space.md,
      marginVertical: space.sm - 2,
      borderRadius: radius.lg,
      backgroundColor: p.surface,
      borderWidth: 1.5,
      borderColor: p.line,
      overflow: "hidden",
    },
    escalated: { borderWidth: 2, borderColor: p.crit },
    edge: { position: "absolute", left: 0, top: 0, bottom: 0, width: 8, overflow: "hidden" },
    edgeSolid: { flex: 1, backgroundColor: p.crit },
    dash: { height: 7, marginBottom: 4, backgroundColor: p.warn },
    dot: { width: 4, height: 4, borderRadius: 2, marginLeft: 2, marginBottom: 5, backgroundColor: p.muted },
    body: { flexDirection: "row", alignItems: "center", gap: space.md, paddingTop: 14, paddingBottom: 8, paddingLeft: 22, paddingRight: 14 },
    tile: {
      width: 64,
      height: 64,
      borderRadius: 15,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: p.surface2,
      borderWidth: 2,
      borderColor: p.line,
    },
    tileText: { ...type.cardTitle, fontSize: 26, color: p.ink },
    main: { flex: 1, gap: 2 },
    label: { fontSize: 19, fontWeight: "700", color: p.ink },
    meta: { flexDirection: "row", alignItems: "center", gap: space.sm },
    metaText: { ...type.meta, color: p.muted },
    marker: { ...type.badge, textTransform: "uppercase", letterSpacing: 0.4 },
    escChip: {
      alignSelf: "flex-start",
      borderRadius: radius.pill,
      paddingHorizontal: 10,
      paddingVertical: 3,
      backgroundColor: p.crit + p.tint,
    },
    escChipText: { ...type.badge, color: p.critInk },
    actions: { paddingTop: 2, paddingBottom: 12, paddingLeft: 22, paddingRight: 12 },
    action: {
      minHeight: 56,
      borderRadius: radius.md,
      backgroundColor: p.brand,
      alignItems: "center",
      justifyContent: "center",
    },
    actionDone: { backgroundColor: p.okInk },
    actionBusy: { opacity: 0.6 },
    actionText: { ...type.button, fontSize: 18, color: p.brandInk },
  });
}

type Styles = ReturnType<typeof makeStyles>;

/** The left edge encodes urgency by pattern and not by colour alone: solid, dashed or dotted. */
function PriorityEdge({ priority, s }: { priority: TaskPriority; s: Styles }) {
  if (priority === "high") return <View style={s.edge}><View style={s.edgeSolid} /></View>;
  const segments = Array.from({ length: EDGE_SEGMENTS }, (_, i) => i);
  if (priority === "medium") {
    return <View style={s.edge}>{segments.map((i) => <View key={i} style={s.dash} />)}</View>;
  }
  return (
    <View style={[s.edge, { flexDirection: "row", flexWrap: "wrap" }]}>
      {segments.map((i) => <View key={i} style={s.dot} />)}
    </View>
  );
}

/**
 * A task in the Inbox. `kind` "open" offers Accept; "mine" (accepted by this waiter) offers Done.
 */
export function TaskCard(props: {
  task: Task;
  kind: "open" | "mine";
  now: number;
  pending: boolean;
  onAction: (task: Task) => unknown;
}) {
  const { task, kind, now, pending, onAction } = props;
  const actionLabel = kind === "mine" ? t.inbox.done : t.inbox.accept;
  const escalated = task.status === "escalated" || task.escalationLevel > 0;
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const markerColor = task.priority === "high" ? p.critInk : task.priority === "medium" ? p.warnInk : p.muted;

  return (
    <View style={[s.card, escalated && s.escalated]} testID={`task-${task.id}`}>
      <PriorityEdge priority={task.priority} s={s} />
      <View style={s.body}>
        <View style={s.tile}>
          <Text style={s.tileText} accessibilityLabel={task.tableName}>{task.tableName}</Text>
        </View>
        <View style={s.main}>
          <Text style={s.label}>{t.taskType[task.type]}</Text>
          <View style={s.meta}>
            <Text style={[s.marker, { color: markerColor }]}>{t.priority[task.priority]}</Text>
            <Text style={s.metaText}>{formatAge(task.createdAt, now)}</Text>
          </View>
          {escalated ? (
            <View style={s.escChip}><Text style={s.escChipText}>{t.inbox.escalated(task.escalationLevel)}</Text></View>
          ) : null}
        </View>
      </View>
      <View style={s.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${actionLabel} ${task.tableName}`}
          disabled={pending}
          onPress={() => void onAction(task)}
          style={[s.action, kind === "mine" && s.actionDone, pending && s.actionBusy]}
        >
          {pending ? <ActivityIndicator color={p.brandInk} /> : <Text style={s.actionText}>{actionLabel}</Text>}
        </Pressable>
      </View>
    </View>
  );
}
