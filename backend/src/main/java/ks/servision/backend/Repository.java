package ks.servision.backend;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import javax.sql.DataSource;
import ks.servision.backend.Views.GuestTable;
import ks.servision.backend.Views.GuestVenue;
import ks.servision.backend.Views.GuestView;
import ks.servision.backend.Views.MenuCategoryView;
import ks.servision.backend.Views.MenuItemView;
import ks.servision.backend.Views.TableRef;
import ks.servision.backend.Views.TableView;
import ks.servision.backend.Views.TaskView;

/** Blocking JDBC access. Never call it from an actor on the default dispatcher or a route thread. */
public final class Repository {
    private static final String TASK_SELECT =
            "select t.id, t.venue_id, t.table_id, d.label as table_name, t.type, t.priority, t.status,"
                    + " t.escalation_level, t.created_at, t.accepted_by, t.accepted_at, t.done_at, t.done_by,"
                    + " t.reopened_at"
                    + " from task t join dining_table d on d.id = t.table_id";
    private static final String TABLE_SELECT =
            "select d.id, d.label, a.id as area_id, a.name as area, d.seats,"
                    + " coalesce(s.state, 'free') as state, coalesce(s.since, now()) as since"
                    + " from dining_table d join area a on a.id = d.area_id"
                    + " left join table_state s on s.table_id = d.id";

    private final DataSource ds;

    public Repository(DataSource ds) {
        this.ds = ds;
    }

    public boolean venueExists(UUID venueId) throws SQLException {
        try (Connection c = ds.getConnection();
                PreparedStatement ps = c.prepareStatement("select 1 from venue where id = ?")) {
            ps.setObject(1, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    public List<TableView> listTables(UUID venueId) throws SQLException {
        String sql = TABLE_SELECT + " where d.venue_id = ? and d.active order by a.sort_order, d.sort_order, d.label";
        try (Connection c = ds.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setObject(1, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                List<TableView> out = new ArrayList<>();
                while (rs.next()) out.add(table(rs));
                return out;
            }
        }
    }

    static final int DEFAULT_TASK_LIMIT = 200;
    static final int MAX_TASK_LIMIT = 500;

    private static final List<String> FINISHED = List.of("done", "cancelled", "merged");

    /**
     * Tasks in any of the given statuses, at most {@code limit} (clamped to 1..{@link #MAX_TASK_LIMIT}). Unfinished
     * lists keep the board order: highest priority first, then newest first. A list of finished statuses only
     * (done, cancelled, merged) is newest first, so it can be paged: {@code before} (exclusive) and {@code since}
     * (inclusive) bound {@code created_at}; the next page is {@code before} = the last task's {@code createdAt}
     * and {@code beforeId} = its id. Tasks created in one transaction share a {@code created_at}, so with a
     * {@code beforeId} the cursor is the pair (created_at, id), newest first, and nothing is skipped between pages;
     * without it {@code before} alone is an exclusive bound on {@code created_at}. Both bounds apply to any list.
     */
    public List<TaskView> listTasks(UUID venueId, List<String> statuses, int limit, Instant since, Instant before,
            UUID beforeId) throws SQLException {
        int n = Math.max(1, Math.min(limit, MAX_TASK_LIMIT));
        String order = FINISHED.containsAll(statuses)
                ? " order by t.created_at desc, t.id desc"
                : " order by case t.priority when 'high' then 0 when 'medium' then 1 else 2 end,"
                        + " t.created_at desc, t.id";
        String sql = TASK_SELECT + " where t.venue_id = ? and t.status = any (?)"
                + " and (?::timestamptz is null or t.created_at >= ?) and (?::timestamptz is null or t.created_at < ?"
                + " or (?::uuid is not null and t.created_at = ? and t.id < ?::uuid))"
                + order + " limit ?";
        try (Connection c = ds.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setObject(1, venueId);
            ps.setArray(2, c.createArrayOf("text", statuses.toArray()));
            OffsetDateTime from = since == null ? null : since.atOffset(java.time.ZoneOffset.UTC);
            OffsetDateTime until = before == null ? null : before.atOffset(java.time.ZoneOffset.UTC);
            ps.setObject(3, from);
            ps.setObject(4, from);
            ps.setObject(5, until);
            ps.setObject(6, until);
            ps.setObject(7, beforeId);
            ps.setObject(8, until);
            ps.setObject(9, beforeId);
            ps.setInt(10, n);
            try (ResultSet rs = ps.executeQuery()) {
                List<TaskView> out = new ArrayList<>();
                while (rs.next()) out.add(task(rs));
                return out;
            }
        }
    }

    public List<TaskView> listTasks(UUID venueId, List<String> statuses, int limit, Instant since, Instant before)
            throws SQLException {
        return listTasks(venueId, statuses, limit, since, before, null);
    }

    public List<TaskView> listTasks(UUID venueId, List<String> statuses) throws SQLException {
        return listTasks(venueId, statuses, DEFAULT_TASK_LIMIT, null, null, null);
    }

    public Optional<TaskView> findTask(UUID taskId) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return findTask(c, taskId);
        }
    }

    /** Does the user hold any role at the venue? The router's own check, on top of the session filter. */
    public boolean isMember(UUID userId, UUID venueId) throws SQLException {
        try (Connection c = ds.getConnection();
                PreparedStatement ps =
                        c.prepareStatement("select 1 from membership where user_id = ? and venue_id = ? and disabled_at is null")) {
            ps.setObject(1, userId);
            ps.setObject(2, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    /**
     * Accepts the task if it is still open or escalated. The WHERE clause is what guarantees a
     * single winner, whatever happens in the actor layer. Empty means someone else got there first
     * (or the task does not exist; callers check with findTask).
     */
    public Optional<TaskView> acceptIfAvailable(UUID taskId, UUID staffId) throws SQLException {
        String sql = "update task set status = 'accepted', accepted_by = ?, accepted_at = now()"
                + " where id = ? and status in ('open', 'escalated')";
        try (Connection c = ds.getConnection()) {
            int updated;
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                ps.setObject(1, staffId);
                ps.setObject(2, taskId);
                updated = ps.executeUpdate();
            }
            if (updated == 0) return Optional.empty();
            return findTask(c, taskId);
        }
    }

    /** Outcome of {@link #acceptIfMember}: {@code member} false means no active role at the venue. */
    public record AcceptAttempt(boolean member, Optional<TaskView> task) {}

    /**
     * Membership check and accept in one transaction. The membership row is read {@code for share}, so a concurrent
     * disable (which updates that row first) either committed before (not a member) or waits until this accept
     * commits and then sees the accepted task when it reopens the member's tasks. Nothing is left stranded.
     */
    public AcceptAttempt acceptIfMember(UUID venueId, UUID taskId, UUID staffId) throws SQLException {
        return Sql.tx(ds, c -> {
            try (PreparedStatement ps = c.prepareStatement("select 1 from membership where user_id = ? and venue_id = ?"
                    + " and disabled_at is null for share")) {
                ps.setObject(1, staffId);
                ps.setObject(2, venueId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) return new AcceptAttempt(false, Optional.empty());
                }
            }
            int updated;
            try (PreparedStatement ps = c.prepareStatement("update task set status = 'accepted', accepted_by = ?,"
                    + " accepted_at = now() where id = ? and venue_id = ? and status in ('open', 'escalated')")) {
                ps.setObject(1, staffId);
                ps.setObject(2, taskId);
                ps.setObject(3, venueId);
                updated = ps.executeUpdate();
            }
            return new AcceptAttempt(true, updated == 0 ? Optional.empty() : findTask(c, taskId));
        });
    }

    /** Table by QR token. Inactive tables do not resolve. */
    public Optional<TableRef> findTableByToken(String qrToken) throws SQLException {
        try (Connection c = ds.getConnection();
                PreparedStatement ps = c.prepareStatement(
                        "select id, venue_id, label from dining_table where qr_token = ? and active")) {
            ps.setString(1, qrToken);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next()
                        ? Optional.of(new TableRef(
                                rs.getObject("id", UUID.class),
                                rs.getObject("venue_id", UUID.class),
                                rs.getString("label")))
                        : Optional.empty();
            }
        }
    }

    public Optional<UUID> findTableVenue(UUID tableId) throws SQLException {
        try (Connection c = ds.getConnection();
                PreparedStatement ps = c.prepareStatement("select venue_id from dining_table where id = ?")) {
            ps.setObject(1, tableId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? Optional.of(rs.getObject(1, UUID.class)) : Optional.empty();
            }
        }
    }

    public List<UUID> listVenueIds() throws SQLException {
        try (Connection c = ds.getConnection();
                PreparedStatement ps = c.prepareStatement("select id from venue");
                ResultSet rs = ps.executeQuery()) {
            List<UUID> out = new ArrayList<>();
            while (rs.next()) out.add(rs.getObject(1, UUID.class));
            return out;
        }
    }

    /** What the guest page shows: venue, table and the available menu by category. */
    public GuestView guestView(TableRef table) throws SQLException {
        try (Connection c = ds.getConnection()) {
            GuestVenue venue;
            try (PreparedStatement ps = c.prepareStatement("select id, name, currency from venue where id = ?")) {
                ps.setObject(1, table.venueId());
                try (ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    venue = new GuestVenue(
                            rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("currency"));
                }
            }
            Map<UUID, MenuCategoryView> categories = new LinkedHashMap<>();
            String sql = "select c.id as category_id, c.name as category, i.id, i.name, i.price_e4, i.vat_letter"
                    + " from menu_category c join menu_item i on i.category_id = c.id and i.available and i.deleted_at is null"
                    + " where c.venue_id = ? and c.deleted_at is null order by c.sort_order, c.name, i.sort_order, i.name";
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                ps.setObject(1, table.venueId());
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        categories
                                .computeIfAbsent(rs.getObject("category_id", UUID.class), id -> {
                                    try {
                                        return new MenuCategoryView(id, rs.getString("category"), new ArrayList<>());
                                    } catch (SQLException e) {
                                        throw new IllegalStateException(e);
                                    }
                                })
                                .items()
                                .add(new MenuItemView(
                                        rs.getObject("id", UUID.class),
                                        rs.getString("name"),
                                        rs.getLong("price_e4"),
                                        rs.getString("vat_letter")));
                    }
                }
            }
            return new GuestView(venue, new GuestTable(table.id(), table.name()), List.copyOf(categories.values()));
        }
    }

    /** Open or escalated tasks of a venue that can still escalate: the timers to re-derive on start. */
    public List<TaskView> escalatable(UUID venueId) throws SQLException {
        String sql = TASK_SELECT + " where t.venue_id = ? and t.status in ('open', 'escalated')"
                + " and t.escalation_level < ? order by t.created_at";
        try (Connection c = ds.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setObject(1, venueId);
            ps.setInt(2, Escalation.MAX_LEVEL);
            try (ResultSet rs = ps.executeQuery()) {
                List<TaskView> out = new ArrayList<>();
                while (rs.next()) out.add(task(rs));
                return out;
            }
        }
    }

    /**
     * One escalation step: open or escalated at {@code expectedLevel} becomes escalated at
     * level + 1 (task-state.ts allows open -> escalated and escalated -> escalated). The WHERE
     * clause makes a stale timer, an accept, or a duplicate timer harmless.
     */
    public Optional<TaskView> escalate(UUID taskId, int expectedLevel) throws SQLException {
        String sql = "update task set status = 'escalated', escalation_level = escalation_level + 1"
                + " where id = ? and status in ('open', 'escalated') and escalation_level = ? and escalation_level < ?";
        try (Connection c = ds.getConnection()) {
            int updated;
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                ps.setObject(1, taskId);
                ps.setInt(2, expectedLevel);
                ps.setInt(3, Escalation.MAX_LEVEL);
                updated = ps.executeUpdate();
            }
            return updated == 0 ? Optional.empty() : findTask(c, taskId);
        }
    }

    static Optional<TableView> findTable(Connection c, UUID tableId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(TABLE_SELECT + " where d.id = ?")) {
            ps.setObject(1, tableId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? Optional.of(table(rs)) : Optional.empty();
            }
        }
    }

    static Optional<TaskView> findTask(Connection c, UUID taskId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(TASK_SELECT + " where t.id = ?")) {
            ps.setObject(1, taskId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? Optional.of(task(rs)) : Optional.empty();
            }
        }
    }

    private static TableView table(ResultSet rs) throws SQLException {
        return new TableView(
                rs.getObject("id", UUID.class),
                rs.getString("label"),
                rs.getObject("area_id", UUID.class),
                rs.getString("area"),
                rs.getInt("seats"),
                rs.getString("state"),
                instant(rs, "since"));
    }

    static TaskView task(ResultSet rs) throws SQLException {
        return new TaskView(
                rs.getObject("id", UUID.class),
                rs.getObject("venue_id", UUID.class),
                rs.getObject("table_id", UUID.class),
                rs.getString("table_name"),
                rs.getString("type"),
                rs.getString("priority"),
                rs.getString("status"),
                rs.getInt("escalation_level"),
                instant(rs, "created_at"),
                rs.getObject("accepted_by", UUID.class),
                instant(rs, "accepted_at"),
                instant(rs, "done_at"),
                rs.getObject("done_by", UUID.class),
                instant(rs, "reopened_at"));
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        OffsetDateTime t = rs.getObject(column, OffsetDateTime.class);
        return t == null ? null : t.toInstant();
    }
}
