import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, SectionList, StyleSheet, Text, View } from "react-native";
import type { Task } from "@servision/api-client";
import { client } from "../api.ts";
import { ConnectionBanner } from "../components/ConnectionBanner.tsx";
import { LoadingView, StatusView } from "../components/StatusViews.tsx";
import { TaskCard } from "../components/TaskCard.tsx";
import { t } from "../i18n/strings.ts";
import { useLive, useLiveStore } from "../live/LiveProvider.tsx";
import { sortTasks } from "../live/VenueStore.ts";
import { space, type, usePalette, type Palette } from "../theme.ts";
import { useNow } from "../useNow.ts";

const NOTICE_MS = 4000;

type Notice = { kind: "warn" | "error"; text: string };

function makeStyles(p: Palette) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: p.paper },
    list: { paddingTop: space.sm, paddingBottom: space.xl },
    listEmpty: { flexGrow: 1 },
    notice: {
      marginHorizontal: space.md,
      marginTop: space.sm,
      padding: space.md,
      borderRadius: 12,
      borderWidth: 1.5,
    },
    noticeWarn: { backgroundColor: p.warn + p.tint, borderColor: p.warn },
    noticeError: { backgroundColor: p.crit + p.tint, borderColor: p.crit },
    noticeText: { ...type.body, fontWeight: "700", color: p.ink },
    stale: { ...type.meta, color: p.muted, textAlign: "center", marginTop: space.sm },
    sectionHead: { ...type.meta, fontWeight: "700", color: p.muted, marginHorizontal: space.lg, marginTop: space.md },
  });
}

type Section = { key: "mine" | "open"; title: string; data: Task[] };

/**
 * Waiter Inbox: the tasks accepted by this waiter ("Të miat", with Done) above everything still unclaimed
 * (open and escalated, with Accept). Both lists are live (see VenueStore).
 */
export default function InboxScreen() {
  const p = usePalette();
  const s = useMemo(() => makeStyles(p), [p]);
  const now = useNow();
  const store = useLiveStore();
  const { open, mine, tasksStatus, tasksStale, tasksRefreshing } = useLive();
  const inFlight = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNotice = useCallback((next: Notice) => {
    setNotice(next);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  /** Runs one request per task at a time; the button shows a spinner meanwhile. */
  const guarded = useCallback(async <T,>(id: string, request: () => Promise<T>): Promise<T | null> => {
    if (inFlight.current.has(id)) return null;
    inFlight.current.add(id);
    setPending((ids) => new Set(ids).add(id));
    try {
      return await request();
    } finally {
      inFlight.current.delete(id);
      setPending((ids) => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  }, []);

  const onAccept = useCallback(
    async (task: Task) => {
      const result = await guarded(task.id, () => client.acceptTask(task.id));
      if (!result) return;
      if (result.ok) {
        store.removeOpen(task.id);
        store.addMine(result.task);
        return;
      }
      switch (result.reason) {
        case "already_accepted":
          store.removeOpen(task.id);
          // A 409 naming ourselves means an earlier attempt got through (for example it timed out
          // after the server committed): the task is ours. No holder means it is no longer open.
          if (result.acceptedBy === store.staffId) {
            store.addMine({ ...task, status: "accepted", acceptedBy: store.staffId });
          } else {
            showNotice({
              kind: "warn",
              text: result.acceptedBy === null ? t.inbox.notOpen : t.inbox.takenByColleague,
            });
          }
          break;
        case "not_found":
          store.removeOpen(task.id);
          showNotice({ kind: "warn", text: t.inbox.taskGone });
          break;
        case "network":
          showNotice({ kind: "error", text: t.inbox.noConnection });
          // The request may have committed before it timed out; the reload finds the task under mine.
          void store.reloadTasks();
          break;
        default:
          showNotice({ kind: "error", text: t.inbox.acceptFailed });
          if (result.reason === "server") void store.reloadTasks();
      }
    },
    [guarded, showNotice, store],
  );

  const onDone = useCallback(
    async (task: Task) => {
      const result = await guarded(task.id, () => client.doneTask(task.id));
      if (!result) return;
      if (result.ok) {
        store.removeMine(task.id);
        return;
      }
      switch (result.reason) {
        case "accepted_by_other":
          store.removeMine(task.id);
          showNotice({ kind: "warn", text: t.inbox.takenByColleague });
          break;
        case "not_accepted":
          store.removeMine(task.id);
          // Already done (for example from another device): nothing to tell.
          if (result.status !== "done") showNotice({ kind: "warn", text: t.inbox.notAccepted });
          break;
        case "not_found":
          store.removeMine(task.id);
          showNotice({ kind: "warn", text: t.inbox.taskGone });
          break;
        case "network":
          showNotice({ kind: "error", text: t.inbox.noConnection });
          break;
        default:
          showNotice({ kind: "error", text: t.inbox.doneFailed });
      }
    },
    [guarded, showNotice, store],
  );

  const sections = useMemo(() => {
    const list: Section[] = [];
    if (mine.length > 0) list.push({ key: "mine", title: t.inbox.mine, data: sortTasks(mine) });
    if (open.length > 0) list.push({ key: "open", title: t.inbox.openTasks, data: sortTasks(open) });
    return list;
  }, [mine, open]);

  if (tasksStatus === "loading") {
    return <LoadingView testID="inbox-loading" label={t.floor.loading} />;
  }
  if (tasksStatus === "error") {
    return (
      <View style={s.screen}>
        <StatusView
          testID="inbox-error"
          title={t.inbox.errorTitle}
          hint={t.inbox.errorHint}
          actionLabel={t.inbox.retry}
          onAction={() => void store.retryTasks()}
        />
      </View>
    );
  }

  return (
    <View style={s.screen}>
      <ConnectionBanner />
      {notice ? (
        <View
          accessibilityRole="alert"
          style={[s.notice, notice.kind === "warn" ? s.noticeWarn : s.noticeError]}
          testID="inbox-notice"
        >
          <Text style={s.noticeText}>{notice.text}</Text>
        </View>
      ) : null}
      {tasksStale ? <Text style={s.stale}>{t.inbox.refreshFailed}</Text> : null}
      <SectionList
        testID="inbox-list"
        sections={sections}
        keyExtractor={(task) => task.id}
        renderItem={({ item, section }) => (
          <TaskCard
            task={item}
            kind={section.key}
            now={now}
            pending={pending.has(item.id)}
            onAction={section.key === "mine" ? onDone : onAccept}
          />
        )}
        // Headings only tell the two lists apart, so a lone list needs none.
        renderSectionHeader={({ section }) =>
          mine.length > 0 ? (
            <Text style={s.sectionHead} accessibilityRole="header" testID={`inbox-section-${section.key}`}>
              {section.title} ({section.data.length})
            </Text>
          ) : null
        }
        stickySectionHeadersEnabled={false}
        contentContainerStyle={[s.list, sections.length === 0 && s.listEmpty]}
        refreshControl={
          <RefreshControl refreshing={tasksRefreshing} onRefresh={() => void store.refreshTasks()} tintColor={p.brand} />
        }
        ListEmptyComponent={<StatusView testID="inbox-empty" title={t.inbox.emptyTitle} hint={t.inbox.emptyHint} />}
      />
    </View>
  );
}
