package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import ks.servision.backend.ManageViews.Section;
import ks.servision.backend.ManageViews.StaffMember;

/**
 * Staff members, their PINs and the sections (groups of tables) assigned to them. Owners and managers manage
 * waiters; only an owner adds, re-PINs or disables a manager, and nobody changes an owner here.
 * PINs are unique among the active members of a venue (the PIN alone picks the person at login): a PIN
 * another active member already has is refused with 409 before anything is written.
 */
public final class StaffAdmin {
    static final Pattern PIN_FORMAT = Pattern.compile("\\d{4,6}");
    private static final int MAX_NAME = 80;
    private static final int MAX_PHONE = 30;
    private static final int MAX_MEMBERS = 60;
    private static final int MAX_SECTION_TABLES = 200;
    private static final String MEMBER_SELECT = "select u.id, u.display_name, u.email, u.phone, m.role,"
            + " exists (select 1 from staff_pin p where p.membership_id = m.id) as has_pin,"
            + " (m.disabled_at is not null or u.disabled) as disabled, m.created_at"
            + " from membership m join app_user u on u.id = m.user_id";

    private final DataSource ds;
    private final Clock clock;

    /** Told (venue, task ids) after a commit that returned accepted tasks to open; wired to the venue's TaskRouter. */
    private volatile BiConsumer<UUID, List<UUID>> onReopened = (venue, tasks) -> {};

    public StaffAdmin(DataSource ds, Clock clock) {
        this.ds = ds;
        this.clock = clock;
    }

    /** Where to report tasks reopened by {@link #disable}, so the router can publish them and arm their timers. */
    void onTasksReopened(BiConsumer<UUID, List<UUID>> listener) {
        this.onReopened = listener;
    }

    public List<StaffMember> list(UUID venue) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return Sql.query(c, MEMBER_SELECT + " where m.venue_id = ? order by case m.role when 'owner' then 0"
                    + " when 'manager' then 1 else 2 end, u.display_name, u.id", StaffAdmin::member, venue);
        }
    }

    /** Adds a waiter or manager with a PIN. Hashing the PIN is slow: call it from the login executor. */
    public Reply add(UUID venue, Principal actor, Body b) throws SQLException {
        return Body.guard(() -> {
            String name = b.requiredText("displayName", MAX_NAME);
            String phone = b.optionalText("phone", MAX_PHONE);
            String role = b.requiredText("role", 20);
            if (!role.equals("waiter") && !role.equals("manager")) throw new Body.Invalid("role");
            String pin = pin(b);
            if (role.equals("manager") && !"owner".equals(actor.role(venue).orElse(null))) {
                return Reply.error(403, "forbidden");
            }
            String hash = Passwords.hash(pin);
            return Sql.tx(ds, c -> {
                lockPins(c, venue);
                if (Sql.first(c, "select count(*) from membership where venue_id = ?", rs -> rs.getLong(1), venue)
                        >= MAX_MEMBERS) {
                    return Reply.conflict("staff_limit");
                }
                if (pinInUse(c, venue, pin, null)) return Reply.conflict("pin_in_use");
                UUID userId = UUID.randomUUID();
                Sql.exec(c, "insert into app_user (id, display_name, phone) values (?, ?, ?)",
                        userId, name, phone == null || phone.isEmpty() ? null : phone);
                UUID membership = UUID.randomUUID();
                Sql.exec(c, "insert into membership (id, user_id, venue_id, role) values (?, ?, ?, ?)",
                        membership, userId, venue, role);
                Sql.exec(c, "insert into staff_pin (membership_id, pin_hash) values (?, ?)", membership, hash);
                Auth.audit(c, clock.instant(), actor.userId(), "staff.add", venue,
                        Map.of("userId", userId, "role", role, "displayName", name));
                return Reply.created(member(c, venue, userId));
            });
        });
    }

    /** Sets or resets a member's PIN. */
    public Reply setPin(UUID venue, Principal actor, UUID userId, Body b) throws SQLException {
        return Body.guard(() -> {
            String pin = pin(b);
            String hash = Passwords.hash(pin);
            return Sql.tx(ds, c -> {
                lockPins(c, venue);
                Target t = target(c, venue, userId);
                Reply refused = refuse(t, actor, venue);
                if (refused != null) return refused;
                if (t.disabled()) return Reply.conflict("staff_disabled");
                if (pinInUse(c, venue, pin, t.membership())) return Reply.conflict("pin_in_use");
                Sql.exec(c, "insert into staff_pin (membership_id, pin_hash) values (?, ?)"
                        + " on conflict (membership_id) do update set pin_hash = excluded.pin_hash, updated_at = now()",
                        t.membership(), hash);
                Auth.audit(c, clock.instant(), actor.userId(), "staff.pin_set", venue, Map.of("userId", userId));
                return Reply.ok(member(c, venue, userId));
            });
        });
    }

    /**
     * Disables the membership: no access, no PIN login, out of their sections, and their sessions for the venue
     * are revoked in the same transaction. The tasks they had accepted go back to open (only the acceptor can finish a
     * task, so they would be stranded); once committed, the venue's TaskRouter publishes and re-arms them. The caller
     * closes their WebSockets after a 200.
     */
    public Reply disable(UUID venue, Principal actor, UUID userId) throws SQLException {
        List<UUID> reopened = new ArrayList<>();
        Reply reply = Sql.tx(ds, c -> {
            reopened.clear();
            lockPins(c, venue);
            Target t = target(c, venue, userId);
            Reply refused = refuse(t, actor, venue);
            if (refused != null) return refused;
            if (!t.disabled()) {
                Instant now = clock.instant();
                Sql.exec(c, "update membership set disabled_at = ? where id = ? and disabled_at is null", now, t.membership());
                Sql.exec(c, "update section set user_id = null where venue_id = ? and user_id = ?", venue, userId);
                int revoked = Auth.revokeMemberSessions(c, now, userId, venue);
                Auth.audit(c, now, actor.userId(), "staff.disable", venue,
                        Map.of("userId", userId, "sessionsRevoked", revoked));
            }
            // also when already disabled: it returns what an earlier disable left behind. Only tasks of a visit that is
            // still going (table occupied, created since it started: the check unfinishedTask makes) go back to open;
            // a task of an ended visit has nobody to serve, so it is cancelled. The clear task of the current stop at
            // needs_clearing is the only way to free the table, so it goes back to open too.
            reopened.addAll(Sql.query(c, "update task t set status = 'open', accepted_by = null, accepted_at = null,"
                    + " escalation_level = 0, reopened_at = now() where t.venue_id = ? and t.status = 'accepted'"
                    + " and t.accepted_by = ? and exists (select 1 from table_state s where s.table_id = t.table_id"
                    + " and ((s.state not in ('free', 'needs_clearing')"
                    + " and t.created_at >= coalesce(s.visit_started_at, '-infinity'))"
                    + " or (t.type = 'clear' and s.state = 'needs_clearing' and t.created_at >= s.since))) returning t.id",
                    rs -> rs.getObject(1, UUID.class), venue, userId));
            Sql.exec(c, "update task set status = 'cancelled' where venue_id = ? and status = 'accepted'"
                    + " and accepted_by = ?", venue, userId);
            return Reply.ok(member(c, venue, userId));
        });
        if (reply.isOk() && !reopened.isEmpty()) onReopened.accept(venue, List.copyOf(reopened));
        return reply;
    }

    /**
     * Re-enables a disabled membership. The member's old PIN is discarded: while they were disabled another member
     * may have taken the same PIN (uniqueness is only among active members), and two matches would lock both out
     * as an ambiguous PIN. The owner sets a new PIN afterwards ({@code hasPin} is false until then). They are not
     * put back into a section. A user the platform disabled stays disabled ({@code 409 user_disabled}).
     */
    public Reply enable(UUID venue, Principal actor, UUID userId) throws SQLException {
        return Sql.tx(ds, c -> {
            lockPins(c, venue);
            Target t = target(c, venue, userId);
            Reply refused = refuse(t, actor, venue);
            if (refused != null) return refused;
            if (Sql.first(c, "select disabled from app_user where id = ?", rs -> rs.getBoolean(1), userId)) {
                return Reply.conflict("user_disabled");
            }
            int enabled = Sql.exec(c, "update membership set disabled_at = null where id = ? and disabled_at is not null",
                    t.membership());
            if (enabled > 0) {
                Sql.exec(c, "delete from staff_pin where membership_id = ?", t.membership());
                Auth.audit(c, clock.instant(), actor.userId(), "staff.enable", venue, Map.of("userId", userId));
            }
            return Reply.ok(member(c, venue, userId));
        });
    }

    // ---- sections ----

    public List<Section> sections(UUID venue) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return sections(c, venue, null);
        }
    }

    public Reply createSection(UUID venue, UUID actor, Body b) throws SQLException {
        return Body.guard(() -> {
            String name = b.requiredText("name", MAX_NAME);
            UUID user = b.uuid("userId");
            List<UUID> tables = tableIds(b);
            Long sort = b.integer("sortOrder", -1_000_000, 1_000_000);
            return Sql.tx(ds, c -> {
                Reply bad = checkSection(c, venue, user, tables);
                if (bad != null) return bad;
                if (Sql.exists(c, "select 1 from section where venue_id = ? and name = ?", venue, name)) {
                    return Reply.conflict("section_exists");
                }
                UUID id = UUID.randomUUID();
                Sql.exec(c, "insert into section (id, venue_id, name, user_id, sort_order) values (?, ?, ?, ?, ?)",
                        id, venue, name, user, sort == null ? 0 : sort.intValue());
                setTables(c, id, tables == null ? List.of() : tables);
                Auth.audit(c, clock.instant(), actor, "section.create", venue, Map.of("sectionId", id, "name", name));
                return Reply.created(sections(c, venue, id).get(0));
            });
        });
    }

    /** Partial update: absent fields stay; {@code userId: null} unassigns; {@code tableIds} replaces the list. */
    public Reply updateSection(UUID venue, UUID actor, UUID id, Body b) throws SQLException {
        return Body.guard(() -> {
            String name = b.has("name") ? b.requiredText("name", MAX_NAME) : null;
            UUID user = b.uuid("userId");
            List<UUID> tables = tableIds(b);
            Long sort = b.integer("sortOrder", -1_000_000, 1_000_000);
            return Sql.tx(ds, c -> {
                if (!Sql.exists(c, "select 1 from section where id = ? and venue_id = ? for update", id, venue)) {
                    return Reply.notFound("section_not_found");
                }
                Reply bad = checkSection(c, venue, user, tables);
                if (bad != null) return bad;
                if (name != null && Sql.exists(c,
                        "select 1 from section where venue_id = ? and name = ? and id <> ?", venue, name, id)) {
                    return Reply.conflict("section_exists");
                }
                Sql.exec(c, "update section set name = coalesce(?, name), user_id = case when ? then ? else user_id end,"
                        + " sort_order = coalesce(?, sort_order) where id = ?",
                        name, b.has("userId"), user, sort == null ? null : sort.intValue(), id);
                if (tables != null) setTables(c, id, tables);
                Auth.audit(c, clock.instant(), actor, "section.update", venue, Map.of("sectionId", id));
                return Reply.ok(sections(c, venue, id).get(0));
            });
        });
    }

    public Reply deleteSection(UUID venue, UUID actor, UUID id) throws SQLException {
        return Sql.tx(ds, c -> {
            if (Sql.exec(c, "delete from section where id = ? and venue_id = ?", id, venue) == 0) {
                return Reply.notFound("section_not_found");
            }
            Auth.audit(c, clock.instant(), actor, "section.delete", venue, Map.of("sectionId", id));
            return Reply.noContent();
        });
    }

    // ---- internals ----

    private static String pin(Body b) {
        String pin = b.requiredText("pin", 20);
        if (!PIN_FORMAT.matcher(pin).matches()) throw new Body.Invalid("pin");
        return pin;
    }

    /** Serialises PIN writes of one venue, so two requests cannot both pass the uniqueness check. */
    private static void lockPins(Connection c, UUID venue) throws SQLException {
        Sql.query(c, "select pg_advisory_xact_lock(hashtext(?))", rs -> 1, "pins:" + venue);
    }

    /** Does an active member other than {@code exceptMembership} already have this PIN? */
    private static boolean pinInUse(Connection c, UUID venue, String pin, UUID exceptMembership) throws SQLException {
        List<String> hashes = Sql.query(c, "select p.pin_hash from staff_pin p join membership m on m.id = p.membership_id"
                + " join app_user u on u.id = m.user_id where m.venue_id = ? and m.disabled_at is null and not u.disabled"
                + " and (?::uuid is null or m.id <> ?::uuid)", rs -> rs.getString(1), venue, exceptMembership, exceptMembership);
        boolean used = false;
        for (String hash : hashes) used |= Passwords.verify(pin, hash); // no early exit: same work either way
        return used;
    }

    private record Target(UUID membership, String role, boolean disabled) {}

    private static Target target(Connection c, UUID venue, UUID userId) throws SQLException {
        return Sql.first(c, "select m.id, m.role, (m.disabled_at is not null or u.disabled) from membership m"
                + " join app_user u on u.id = m.user_id where m.venue_id = ? and m.user_id = ? for update of m",
                rs -> new Target(rs.getObject(1, UUID.class), rs.getString(2), rs.getBoolean(3)), venue, userId);
    }

    /** Null if the actor may change this member, otherwise the refusal. */
    private static Reply refuse(Target t, Principal actor, UUID venue) {
        if (t == null) return Reply.notFound("staff_not_found");
        if (t.role().equals("owner")) return Reply.conflict("cannot_modify_owner");
        if (t.role().equals("manager") && !"owner".equals(actor.role(venue).orElse(null))) {
            return Reply.error(403, "forbidden");
        }
        return null;
    }

    private static StaffMember member(Connection c, UUID venue, UUID userId) throws SQLException {
        return Sql.first(c, MEMBER_SELECT + " where m.venue_id = ? and u.id = ?", StaffAdmin::member, venue, userId);
    }

    private static StaffMember member(java.sql.ResultSet rs) throws SQLException {
        return new StaffMember(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getString(4),
                rs.getString(5), rs.getBoolean(6), rs.getBoolean(7), Sql.instant(rs, "created_at"));
    }

    /** Null when {@code tableIds} is absent; the table ids otherwise. */
    private static List<UUID> tableIds(Body b) {
        JsonNode v = b.raw("tableIds");
        if (v == null || v.isNull()) return null;
        if (!v.isArray() || v.size() > MAX_SECTION_TABLES) throw new Body.Invalid("tableIds");
        Set<UUID> ids = new LinkedHashSet<>();
        for (JsonNode n : v) {
            try {
                if (!n.isTextual()) throw new Body.Invalid("tableIds");
                ids.add(UUID.fromString(n.asText()));
            } catch (IllegalArgumentException e) {
                throw new Body.Invalid("tableIds");
            }
        }
        return List.copyOf(ids);
    }

    /** Null if the assignee is an active member and every table is an active table of the venue. */
    private static Reply checkSection(Connection c, UUID venue, UUID user, List<UUID> tables) throws SQLException {
        if (user != null && !Sql.exists(c,
                "select 1 from membership where user_id = ? and venue_id = ? and disabled_at is null", user, venue)) {
            return Reply.invalid("invalid_userId");
        }
        if (tables != null && !tables.isEmpty()) {
            long found = Sql.first(c, "select count(*) from dining_table where venue_id = ? and active and id = any (?)",
                    rs -> rs.getLong(1), venue, c.createArrayOf("uuid", tables.toArray()));
            if (found != tables.size()) return Reply.invalid("invalid_tableIds");
        }
        return null;
    }

    private static void setTables(Connection c, UUID section, List<UUID> tables) throws SQLException {
        Sql.exec(c, "delete from section_table where section_id = ?", section);
        for (UUID t : tables) Sql.exec(c, "insert into section_table (section_id, table_id) values (?, ?)", section, t);
    }

    private static List<Section> sections(Connection c, UUID venue, UUID only) throws SQLException {
        String sql = "select s.id, s.name, s.user_id, u.display_name, s.sort_order,"
                + " coalesce(array_agg(d.id order by d.sort_order, d.label) filter (where d.id is not null), '{}')"
                + " from section s left join app_user u on u.id = s.user_id"
                + " left join section_table st on st.section_id = s.id"
                + " left join dining_table d on d.id = st.table_id and d.active"
                + " where s.venue_id = ? and (?::uuid is null or s.id = ?::uuid)"
                + " group by s.id, u.display_name order by s.sort_order, s.name";
        return Sql.query(c, sql, rs -> new Section(rs.getObject(1, UUID.class), rs.getString(2),
                rs.getObject(3, UUID.class), rs.getString(4), rs.getInt(5),
                List.of((UUID[]) rs.getArray(6).getArray())), venue, only, only);
    }
}
