package ks.servision.backend;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.security.MessageDigest;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import javax.sql.DataSource;
import ks.servision.backend.Results.DoneResult;
import ks.servision.backend.Results.GuestResult;
import ks.servision.backend.Results.OverrideResult;
import ks.servision.backend.Views.ActionBody;
import ks.servision.backend.Views.GuestTask;
import ks.servision.backend.Views.LineRequest;
import ks.servision.backend.Views.OrderBody;
import ks.servision.backend.Views.TableRef;
import ks.servision.backend.Views.TableView;
import ks.servision.backend.Views.TaskView;

/**
 * The transactional writes behind guest actions, done and overrides. Each method is one database
 * transaction and returns what to publish after the commit. Blocking: call it only from the
 * TaskRouter, which serialises writes per venue (the row locks and conditional UPDATEs below are the
 * second guard). Table moves go through {@link TableStates}, the mirror of packages/domain.
 */
public final class Operations {
    private final DataSource ds;

    public Operations(DataSource ds) {
        this.ds = ds;
    }

    public record TaskRemoval(UUID id, String reason) {}

    /** What changed in a committed transaction: published to WebSocket clients. */
    public record Changes(List<TaskView> upserted, List<TaskRemoval> removed, List<TableView> tables) {
        static final Changes NONE = new Changes(List.of(), List.of(), List.of());
    }

    public record Outcome<R>(R result, Changes changes) {
        static <R> Outcome<R> of(R result) {
            return new Outcome<>(result, Changes.NONE);
        }
    }

    // ---- guest actions -------------------------------------------------------------------------

    /**
     * An {@code Idempotency-Key} and the QR token it is scoped to. A keyed write is applied once: a retry within
     * {@link #IDEMPOTENCY_WINDOW} gets the stored response back, the same key with another request is refused.
     */
    public record Idempotency(String qrToken, String key) {}

    static final String IDEMPOTENCY_WINDOW = "24 hours";

    public Outcome<GuestResult> guestOrder(TableRef ref, List<LineRequest> lines, Idempotency idem)
            throws SQLException {
        return tx(c -> {
            byte[] hash = idem == null ? null : hashOf(lines);
            GuestResult replay = replay(c, idem, "orders", hash);
            if (replay != null) return Outcome.of(replay);
            Map<UUID, MenuRow> menu = loadMenu(c, ref.venueId(), lines);
            if (menu == null) return Outcome.of(new GuestResult.Rejected("unknown_menu_item"));
            TableRow initial = lockTable(c, ref.venueId(), ref.id());
            if (initial == null) return Outcome.of(new GuestResult.Rejected("table_not_found"));
            String refusal = refuseVisit(c, initial);
            if (refusal != null) return Outcome.of(new GuestResult.Rejected(refusal));
            TableRow t = ensureOccupied(c, initial);

            UUID tabId = openTab(c, t);
            long total = 0;
            for (LineRequest l : lines) total += menu.get(l.menuItemId()).priceE4() * l.quantity();
            UUID orderId = insertOrder(c, tabId, total, lines, menu);

            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("orderId", orderId);
            payload.put("tabId", tabId);
            payload.put("totalE4", total);
            payload.put("lines", lines.stream()
                    .map(l -> Map.of("menuItemId", l.menuItemId(), "quantity", l.quantity()))
                    .toList());
            if (t.state().equals("seated") || t.state().equals("attended")) {
                t = moveTo(c, t, "ordered", "order.placed", "qr", null, payload);
            } else {
                insertEvent(c, t, "order.placed", "qr", null, payload);
            }
            List<TaskView> tasks = new ArrayList<>();
            greetIfFirst(c, initial, t, tasks);
            TaskView task = insertTask(c, t, "confirm_order", "medium");
            tasks.add(task);
            GuestResult.Ok ok = new GuestResult.Ok(new OrderBody(orderId, tabId, total, GuestTask.of(task), t.state()));
            remember(c, idem, "orders", hash, ok);
            return new Outcome<>(ok, changes(c, initial, t, tasks));
        });
    }

    public Outcome<GuestResult> guestCall(TableRef ref, Idempotency idem) throws SQLException {
        return tx(c -> {
            GuestResult replay = replay(c, idem, "call", EMPTY_HASH);
            if (replay != null) return Outcome.of(replay);
            TableRow initial = lockTable(c, ref.venueId(), ref.id());
            if (initial == null) return Outcome.of(new GuestResult.Rejected("table_not_found"));
            String refusal = refuseVisit(c, initial);
            if (refusal != null) return Outcome.of(new GuestResult.Rejected(refusal));
            TableRow t = ensureOccupied(c, initial);
            // service.call has no state effect
            insertEvent(c, t, "service.call", "qr", null, Map.of());
            List<TaskView> tasks = new ArrayList<>();
            greetIfFirst(c, initial, t, tasks);
            TaskView task = insertTask(c, t, "call", "high");
            tasks.add(task);
            GuestResult.Ok ok = new GuestResult.Ok(new ActionBody(GuestTask.of(task), t.state()));
            remember(c, idem, "call", EMPTY_HASH, ok);
            return new Outcome<>(ok, changes(c, initial, t, tasks));
        });
    }

    /**
     * Bill request. The diagram only reaches bill_requested from ordered (or away, via its previous
     * state), so a table that is seated or attended passes through ordered with a system event: the
     * guests ordered without the QR. A second request while a bring_bill task is unfinished returns
     * that task instead of a duplicate, unless a waiter accepted it at least {@link #ACCEPTED_REOPEN_AFTER}
     * ago and never finished it: then the task is reopened (see {@link #reopen}).
     */
    public Outcome<GuestResult> guestBill(TableRef ref, Idempotency idem) throws SQLException {
        return tx(c -> {
            GuestResult replay = replay(c, idem, "bill", EMPTY_HASH);
            if (replay != null) return Outcome.of(replay);
            TableRow initial = lockTable(c, ref.venueId(), ref.id());
            if (initial == null) return Outcome.of(new GuestResult.Rejected("table_not_found"));
            String refusal = refuseVisit(c, initial);
            if (refusal != null) return Outcome.of(new GuestResult.Rejected(refusal));
            TableRow t = ensureOccupied(c, initial);

            Optional<TaskView> existing = unfinishedTask(c, t.id(), "bring_bill");
            if (existing.isPresent()) {
                TaskView task = existing.get();
                List<TaskView> reopened = List.of();
                if (task.status().equals("accepted") && acceptedLongAgo(c, task.id())) {
                    // the waiter who took it never finished it: ask again, so the others see it and it escalates
                    task = reopen(c, task.id());
                    reopened = List.of(task);
                }
                GuestResult.Ok ok = new GuestResult.Ok(new ActionBody(GuestTask.of(task), t.state()));
                remember(c, idem, "bill", EMPTY_HASH, ok);
                return new Outcome<>(ok, changes(c, initial, t, reopened));
            }
            if (t.state().equals("seated") || t.state().equals("attended")) {
                t = moveTo(c, t, "ordered", "table.state_inferred", "system", null,
                        Map.of("from", t.state(), "to", "ordered", "reason", "bill_requested"));
            }
            Map<String, Object> payload = Map.of();
            if (t.state().equals("ordered")) {
                t = moveTo(c, t, "bill_requested", "service.bill", "qr", null, payload);
            } else {
                insertEvent(c, t, "service.bill", "qr", null, payload);
            }
            exec(c, "update tab set status = 'bill_requested' where table_id = ? and status = 'open'", t.id());
            List<TaskView> tasks = new ArrayList<>();
            greetIfFirst(c, initial, t, tasks);
            TaskView task = insertTask(c, t, "bring_bill", "high");
            tasks.add(task);
            GuestResult.Ok ok = new GuestResult.Ok(new ActionBody(GuestTask.of(task), t.state()));
            remember(c, idem, "bill", EMPTY_HASH, ok);
            return new Outcome<>(ok, changes(c, initial, t, tasks));
        });
    }

    /** The first guest action on a free table seats it (see {@link #ensureOccupied}) and asks for a greeting. */
    private static void greetIfFirst(Connection c, TableRow before, TableRow after, List<TaskView> tasks)
            throws SQLException {
        if (before.state().equals("free")) tasks.add(insertTask(c, after, "greet", "medium"));
    }

    /** An accepted task this old is considered stranded when the guest asks again. */
    static final String ACCEPTED_REOPEN_AFTER = "5 minutes";

    /** Guest-started visits one table may have per rolling {@link #QR_VISIT_WINDOW}, per QR code. */
    static final int MAX_QR_VISITS = 3;

    static final java.time.Duration QR_VISIT_WINDOW = java.time.Duration.ofHours(1);

    private static boolean acceptedLongAgo(Connection c, UUID taskId) throws SQLException {
        return Sql.exists(c, "select 1 from task where id = ? and accepted_at <= now() - interval '"
                + ACCEPTED_REOPEN_AFTER + "'", taskId);
    }

    /**
     * accepted -> open (legal in task-state.ts): nobody holds it, it escalates again from now, and the caller
     * publishes it as upserted so the waiters' boards show it.
     */
    static TaskView reopen(Connection c, UUID taskId) throws SQLException {
        exec(c, "update task set status = 'open', accepted_by = null, accepted_at = null, escalation_level = 0,"
                + " reopened_at = now() where id = ? and status = 'accepted'", taskId);
        return Repository.findTask(c, taskId).orElseThrow();
    }

    /**
     * Why a guest action must not seat this table: needs_clearing (the tab is closed; ordering from a photographed QR
     * must stop) is {@code table_closed}. A free table is seated by the first scan, and QR codes are printed and
     * photographable, so a table takes at most {@link #MAX_QR_VISITS} guest-started visits per
     * {@link #QR_VISIT_WINDOW} for the code it has now: the next one is {@code too_many_visits}, recorded as a
     * {@code qr.refused} event for the owner's Alerts. A new code (rotation) starts the count again. Null when the
     * action may go on. Occupied tables are never refused.
     */
    private static String refuseVisit(Connection c, TableRow t) throws SQLException {
        if (t.state().equals("needs_clearing")) return "table_closed";
        if (!t.state().equals("free")) return null;
        String code = codeFingerprint(c, t.id());
        int visits = Sql.first(c, "select count(*) from table_event where table_id = ? and type = 'table.seated'"
                + " and source = 'qr' and payload->>'qr' = ? and occurred_at > now() - ?::interval",
                rs -> rs.getInt(1), t.id(), code, QR_VISIT_WINDOW.toMinutes() + " minutes");
        if (visits < MAX_QR_VISITS) return null;
        insertEvent(c, t, QR_REFUSED, "qr", null, Map.of("qr", code));
        return "too_many_visits";
    }

    static final String QR_REFUSED = "qr.refused";

    /** Identifies the table's current QR code in its events without storing the code itself. */
    private static String codeFingerprint(Connection c, UUID tableId) throws SQLException {
        return Sql.first(c, "select md5(qr_token) from dining_table where id = ?", rs -> rs.getString(1), tableId);
    }

    // ---- idempotency ---------------------------------------------------------------------------

    private static final byte[] EMPTY_HASH = sha256(new byte[0]);

    private static byte[] hashOf(List<LineRequest> lines) {
        try {
            return sha256(Json.MAPPER.writeValueAsBytes(lines));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * The stored answer for this key: the original response, a conflict when the key was used for another request,
     * or null when the key is new (or there is none). Expired rows are swept first.
     */
    private static GuestResult replay(Connection c, Idempotency idem, String action, byte[] hash) throws SQLException {
        if (idem == null) return null;
        exec(c, "delete from guest_idempotency where created_at < now() - interval '" + IDEMPOTENCY_WINDOW + "'");
        try (PreparedStatement ps = c.prepareStatement("select action, request_hash, response::text from guest_idempotency"
                + " where qr_token = ? and idem_key = ?")) {
            ps.setString(1, idem.qrToken());
            ps.setString(2, idem.key());
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                if (!rs.getString(1).equals(action) || !MessageDigest.isEqual(rs.getBytes(2), hash)) {
                    return new GuestResult.Rejected("idempotency_conflict");
                }
                JsonNode body = Json.MAPPER.readTree(rs.getString(3));
                // rows stored before guests were limited to id, type and status hold the whole task: cut it down
                if (body instanceof ObjectNode obj && obj.get("task") instanceof ObjectNode task) {
                    ObjectNode slim = Json.MAPPER.createObjectNode();
                    for (String f : List.of("id", "type", "status")) if (task.has(f)) slim.set(f, task.get(f));
                    obj.set("task", slim);
                }
                return new GuestResult.Ok(body);
            } catch (JsonProcessingException e) {
                throw new IllegalStateException(e);
            }
        }
    }

    /** Stores a successful answer under the key, in the transaction of the write it describes. */
    private static void remember(Connection c, Idempotency idem, String action, byte[] hash, GuestResult.Ok ok)
            throws SQLException {
        if (idem == null) return;
        String json;
        try {
            json = Json.MAPPER.writeValueAsString(ok.body());
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
        exec(c, "insert into guest_idempotency (qr_token, idem_key, action, request_hash, status, response)"
                + " values (?, ?, ?, ?, 201, ?::jsonb) on conflict do nothing",
                idem.qrToken(), idem.key(), action, hash, json);
    }

    // ---- staff actions -------------------------------------------------------------------------

    /**
     * accepted -> done, only by the staff member who accepted (task-state.ts also allows done from
     * open and escalated; the slice-2 spec does not). Finishing bring_bill moves the table on to
     * needs_clearing when the diagram allows it from where the table is now.
     */
    public Outcome<DoneResult> done(UUID venueId, UUID taskId, UUID staffId) throws SQLException {
        return tx(c -> {
            Optional<TaskView> found = Repository.findTask(c, taskId);
            if (found.isEmpty() || !found.get().venueId().equals(venueId)) {
                return Outcome.of(new DoneResult.TaskNotFound());
            }
            if (!staffBelongs(c, staffId, venueId)) return Outcome.of(new DoneResult.UnknownStaff());

            int updated = exec(c, "update task set status = 'done', done_at = now(), done_by = ?"
                    + " where id = ? and status = 'accepted' and accepted_by = ?", staffId, taskId, staffId);
            if (updated == 0) {
                TaskView now = Repository.findTask(c, taskId).orElseThrow();
                String error = now.status().equals("accepted") ? "accepted_by_other" : "not_accepted";
                return Outcome.of(new DoneResult.Conflict(error, now.status(), now.acceptedBy()));
            }
            TaskView done = Repository.findTask(c, taskId).orElseThrow();
            List<TableView> tables = List.of();
            List<TaskView> upserted = new ArrayList<>();
            List<TaskRemoval> removed = new ArrayList<>(List.of(new TaskRemoval(taskId, "done")));
            if (done.type().equals("greet")) {
                // staff.greeted: Seated -> Attended (event catalogue); later states stay as they are
                TableRow initial = lockTable(c, venueId, done.tableId());
                if (initial != null && initial.state().equals("seated") && belongsToCurrentVisit(initial, done)) {
                    TableRow t = moveTo(c, initial, "attended", "staff.greeted", "staff", staffId,
                            Map.of("taskId", taskId));
                    tables = changes(c, initial, t, List.of()).tables();
                }
            } else if (done.type().equals("clear")) {
                // staff.cleared: Needs clearing -> Free. Only the clear task of this very stop at needs_clearing
                // counts: one left accepted by an earlier party must not free the table under the next one.
                TableRow initial = lockTable(c, venueId, done.tableId());
                if (initial != null && initial.state().equals("needs_clearing")
                        && !done.createdAt().isBefore(stateSince(c, initial.id()))) {
                    TableRow t = moveTo(c, initial, "free", "staff.cleared", "staff", staffId,
                            Map.of("taskId", taskId));
                    removed.addAll(endVisit(c, t.id()));
                    tables = changes(c, initial, t, List.of()).tables();
                }
            } else if (done.type().equals("bring_bill")) {
                TableRow initial = lockTable(c, venueId, done.tableId());
                // only a bill from the table's current visit may end it: a bill left accepted by a
                // visit that was overridden away must not move the next party's table
                if (initial != null && belongsToCurrentVisit(initial, done)) {
                    insertEvent(c, initial, "staff.bill_brought", "staff", staffId, Map.of("taskId", taskId));
                    TableRow t = initial;
                    if (TableStates.canTransition(t.state(), t.previous(), "needs_clearing")) {
                        t = moveTo(c, t, "needs_clearing", "staff.guests_left", "staff", staffId,
                                Map.of("reason", "bill_done", "taskId", taskId));
                        removed.addAll(endVisit(c, t.id()));
                        // the table is dirty: ask for it to be cleared (a low-priority Clear table task)
                        upserted.add(insertTask(c, t, "clear", "low"));
                    }
                    tables = changes(c, initial, t, List.of()).tables();
                }
            }
            return new Outcome<>(new DoneResult.Done(done), new Changes(upserted, removed, tables));
        });
    }

    /** Owner override: forces any state except away (it needs a state to come back to). */
    public Outcome<OverrideResult> override(UUID venueId, UUID tableId, String state, UUID staffId)
            throws SQLException {
        return tx(c -> {
            TableRow t = lockTable(c, venueId, tableId);
            if (t == null) return Outcome.of(new OverrideResult.TableNotFound());
            if (!staffBelongs(c, staffId, venueId)) return Outcome.of(new OverrideResult.UnknownStaff());
            if (t.state().equals(state)) {
                return Outcome.of(new OverrideResult.Ok(Repository.findTable(c, tableId).orElseThrow()));
            }
            updateState(c, tableId, state, null);
            insertEvent(c, t, "staff.override", "staff", staffId, Map.of("from", t.state(), "to", state));
            Auth.audit(c, Instant.now(), staffId, "table.override", venueId,
                    Map.of("tableId", tableId, "from", t.state(), "to", state));
            List<TaskRemoval> removed = TableStates.closesTab(state) ? endVisit(c, tableId) : List.of();
            TableView view = Repository.findTable(c, tableId).orElseThrow();
            return new Outcome<>(new OverrideResult.Ok(view), new Changes(List.of(), removed, List.of(view)));
        });
    }

    // ---- building blocks -----------------------------------------------------------------------

    /** {@code visitStart} is when the current visit began (null for tables that never had one). */
    private record TableRow(UUID id, UUID venueId, String state, String previous, Instant visitStart) {}

    private record MenuRow(UUID id, String name, long priceE4, String vatLetter) {}

    /** Creates the state row if the table has none, then locks it for the rest of the transaction. */
    private static TableRow lockTable(Connection c, UUID venueId, UUID tableId) throws SQLException {
        exec(c, "insert into table_state (table_id, state) select id, 'free' from dining_table"
                + " where id = ? and venue_id = ? on conflict do nothing", tableId, venueId);
        try (PreparedStatement ps = c.prepareStatement(
                "select s.state, s.previous_state, s.visit_started_at from table_state s join dining_table d on d.id = s.table_id"
                        + " where s.table_id = ? and d.venue_id = ? for update of s")) {
            ps.setObject(1, tableId);
            ps.setObject(2, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                OffsetDateTime visit = rs.getObject(3, OffsetDateTime.class);
                return new TableRow(tableId, venueId, rs.getString(1), rs.getString(2),
                        visit == null ? null : visit.toInstant());
            }
        }
    }

    /**
     * A guest at the table: the first scan seats a free table, and a scan at an away table means
     * the guests are back. Call {@link #refuseVisit} first: it keeps needs_clearing and QR replays out.
     */
    private static TableRow ensureOccupied(Connection c, TableRow t) throws SQLException {
        return switch (t.state()) {
            case "free" -> moveTo(c, t, "seated", "table.seated", "qr", null, Map.of("qr", codeFingerprint(c, t.id())));
            case "away" -> moveTo(c, t, t.previous(), "table.returned", "qr", null, Map.of());
            default -> t;
        };
    }

    /**
     * A legal move (per the mirrored diagram) with its event. Moves that end the visit
     * (needs_clearing, free) are followed by {@link #endVisit} by the caller.
     */
    private static TableRow moveTo(Connection c, TableRow t, String to, String eventType, String source,
            UUID actor, Object payload) throws SQLException {
        if (!TableStates.canTransition(t.state(), t.previous(), to)) {
            throw new IllegalStateException("Illegal table transition: " + t.state() + " -> " + to);
        }
        String previous = to.equals("away") ? t.state() : null;
        Instant visitStart = updateState(c, t.id(), to, previous);
        insertEvent(c, t, eventType, source, actor, payload);
        return new TableRow(t.id(), t.venueId(), to, previous, visitStart);
    }

    /**
     * Writes the new state. A visit begins when a table leaves free or needs_clearing for an
     * occupied state; the returned instant is the (possibly new) visit start.
     */
    private static Instant updateState(Connection c, UUID tableId, String to, String previous) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "update table_state set"
                        + " visit_started_at = case when state in ('free', 'needs_clearing')"
                        + "   and ?::text not in ('free', 'needs_clearing') then now() else visit_started_at end,"
                        + " state = ?, previous_state = ?, since = now(), last_event_seq = last_event_seq + 1"
                        + " where table_id = ? returning visit_started_at")) {
            ps.setString(1, to);
            ps.setString(2, to);
            ps.setString(3, previous);
            ps.setObject(4, tableId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                OffsetDateTime visit = rs.getObject(1, OffsetDateTime.class);
                return visit == null ? null : visit.toInstant();
            }
        }
    }

    /**
     * The visit is over (the table went to needs_clearing or free): close its tab and cancel the
     * tasks nobody has taken (open, escalated; legal in task-state.ts), which also stops their
     * timers once the router publishes the removals. Accepted tasks stay with their waiter, who can
     * still finish them, but they belong to the old visit and no longer move the table.
     */
    private static List<TaskRemoval> endVisit(Connection c, UUID tableId) throws SQLException {
        closeTab(c, tableId);
        List<TaskRemoval> cancelled = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(
                "update task set status = 'cancelled' where table_id = ? and status in ('open', 'escalated')"
                        + " returning id")) {
            ps.setObject(1, tableId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) cancelled.add(new TaskRemoval(rs.getObject(1, UUID.class), "cancelled"));
            }
        }
        return cancelled;
    }

    /** When the table last changed state. */
    private static Instant stateSince(Connection c, UUID tableId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("select since from table_state where table_id = ?")) {
            ps.setObject(1, tableId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getObject(1, OffsetDateTime.class).toInstant();
            }
        }
    }

    private static boolean belongsToCurrentVisit(TableRow t, TaskView task) {
        if (TableStates.closesTab(t.state())) return false; // free or needs_clearing: no visit
        return t.visitStart() == null || !task.createdAt().isBefore(t.visitStart());
    }

    private static void insertEvent(Connection c, TableRow t, String type, String source, UUID actor, Object payload)
            throws SQLException {
        String json;
        try {
            json = Json.MAPPER.writeValueAsString(payload);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
        // UUIDv7, as the data model asks. Events that devices create (station sync) will bring their own ids.
        exec(c, "insert into table_event (id, venue_id, table_id, occurred_at, type, source, actor_user_id, payload)"
                + " values (?, ?, ?, now(), ?, ?, ?, ?::jsonb)",
                Uuids.v7(), t.venueId(), t.id(), type, source, actor, json);
    }

    private static UUID openTab(Connection c, TableRow t) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "select id from tab where table_id = ? and status <> 'closed' for update")) {
            ps.setObject(1, t.id());
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) return rs.getObject(1, UUID.class);
            }
        }
        UUID id = UUID.randomUUID();
        exec(c, "insert into tab (id, venue_id, table_id) values (?, ?, ?)", id, t.venueId(), t.id());
        return id;
    }

    private static void closeTab(Connection c, UUID tableId) throws SQLException {
        exec(c, "update tab set status = 'closed', closed_at = now() where table_id = ? and status <> 'closed'",
                tableId);
    }

    /** Menu rows of the venue for the requested items, or null if any is unknown, unavailable or foreign. */
    private static Map<UUID, MenuRow> loadMenu(Connection c, UUID venueId, List<LineRequest> lines)
            throws SQLException {
        Set<UUID> ids = lines.stream().map(LineRequest::menuItemId).collect(Collectors.toSet());
        Map<UUID, MenuRow> rows = new HashMap<>();
        try (PreparedStatement ps = c.prepareStatement(
                "select i.id, i.name, i.price_e4, i.vat_letter from menu_item i join menu_category c on c.id = i.category_id"
                        + " where i.venue_id = ? and i.available and i.deleted_at is null and c.deleted_at is null"
                        + " and i.id = any (?)")) {
            ps.setObject(1, venueId);
            ps.setArray(2, c.createArrayOf("uuid", ids.toArray()));
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    UUID id = rs.getObject("id", UUID.class);
                    rows.put(id, new MenuRow(id, rs.getString("name"), rs.getLong("price_e4"),
                            rs.getString("vat_letter")));
                }
            }
        }
        return rows.size() == ids.size() ? rows : null;
    }

    private static UUID insertOrder(Connection c, UUID tabId, long total, List<LineRequest> lines,
            Map<UUID, MenuRow> menu) throws SQLException {
        UUID orderId = UUID.randomUUID();
        exec(c, "insert into guest_order (id, tab_id, total_e4) values (?, ?, ?)", orderId, tabId, total);
        for (LineRequest l : lines) {
            MenuRow m = menu.get(l.menuItemId());
            exec(c, "insert into order_line (order_id, menu_item_id, name_snapshot, unit_price_e4_snapshot,"
                    + " vat_letter, quantity) values (?, ?, ?, ?, ?, ?)",
                    orderId, m.id(), m.name(), m.priceE4(), m.vatLetter(), l.quantity());
        }
        return orderId;
    }

    private static TaskView insertTask(Connection c, TableRow t, String type, String priority) throws SQLException {
        UUID id = UUID.randomUUID();
        exec(c, "insert into task (id, venue_id, table_id, type, priority) values (?, ?, ?, ?, ?)",
                id, t.venueId(), t.id(), type, priority);
        return Repository.findTask(c, id).orElseThrow();
    }

    private static Optional<TaskView> unfinishedTask(Connection c, UUID tableId, String type) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "select t.id from task t where t.table_id = ? and t.type = ?"
                        + " and t.status in ('open', 'escalated', 'accepted')"
                        // only this visit's: a bill left over from an earlier party must not answer for this one
                        + " and t.created_at >= coalesce((select visit_started_at from table_state"
                        + "   where table_id = t.table_id), '-infinity')"
                        + " order by t.created_at limit 1")) {
            ps.setObject(1, tableId);
            ps.setString(2, type);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? Repository.findTask(c, rs.getObject(1, UUID.class)) : Optional.empty();
            }
        }
    }

    private static boolean staffBelongs(Connection c, UUID staffId, UUID venueId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("select 1 from membership where user_id = ? and venue_id = ? and disabled_at is null")) {
            ps.setObject(1, staffId);
            ps.setObject(2, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    /** Task upserts plus the table view if the state moved between {@code before} and {@code after}. */
    private static Changes changes(Connection c, TableRow before, TableRow after, List<TaskView> upserted)
            throws SQLException {
        List<TableView> tables = new ArrayList<>();
        if (!before.state().equals(after.state())) {
            tables.add(Repository.findTable(c, after.id()).orElseThrow());
        }
        return new Changes(upserted, List.of(), tables);
    }

    private static int exec(Connection c, String sql, Object... params) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) ps.setObject(i + 1, params[i]);
            return ps.executeUpdate();
        }
    }

    @FunctionalInterface
    private interface Tx<T> {
        T run(Connection c) throws SQLException;
    }

    private <T> T tx(Tx<T> work) throws SQLException {
        try (Connection c = ds.getConnection()) {
            c.setAutoCommit(false);
            try {
                T result = work.run(c);
                c.commit();
                return result;
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        }
    }
}
