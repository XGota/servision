package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import ks.servision.backend.AdminViews.DisabledUser;
import ks.servision.backend.AdminViews.ImportResult;
import ks.servision.backend.AdminViews.Incident;
import ks.servision.backend.AdminViews.MemberRow;
import ks.servision.backend.AdminViews.NewOwner;
import ks.servision.backend.AdminViews.NewTable;
import ks.servision.backend.AdminViews.NewVenue;
import ks.servision.backend.AdminViews.OwnerRef;
import ks.servision.backend.AdminViews.StationCounts;
import ks.servision.backend.AdminViews.VenueCreated;
import ks.servision.backend.AdminViews.VenueDetail;
import ks.servision.backend.AdminViews.VenueRow;

/**
 * What the Servision operators do across venues: create a venue with its first owner, look at venues and
 * incidents, issue pairing codes, import menus, disable a user. Reached only through admin sessions (see
 * {@link AdminRoutes}); every write is audited in the transaction that makes it, with the admin as actor. The
 * temporary password of a new owner goes into the response and nowhere else: not the audit details, not a log.
 */
public final class PlatformAdmin {
    static final String DEFAULT_TIMEZONE = "Europe/Belgrade";
    static final String DEFAULT_AREA = "Salla";
    static final int TEMP_PASSWORD_LENGTH = 20;
    /** No 0/O, 1/I/l: the password is read from a screen and typed by hand. */
    private static final String PASSWORD_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern EMAIL = Pattern.compile("[^@\\s]+@[^@\\s]+\\.[^@\\s]+");
    private static final Pattern STAFF_CODE = Pattern.compile("[A-Za-z0-9]{4,12}");
    private static final int MAX_NAME = 80;
    private static final int MAX_EMAIL = 254;
    private static final int MAX_TABLES = 200;
    private static final int MAX_TABLE_NAME = 40;
    private static final int MAX_SEATS = 50;
    private static final int DEFAULT_SEATS = 4;
    private static final int ATTEMPTS = 10;

    private final DataSource ds;
    private final Clock clock;
    private final VenueAdmin venueAdmin;
    private final Stations stations;

    public PlatformAdmin(DataSource ds, Clock clock, VenueAdmin venueAdmin, Stations stations) {
        this.ds = ds;
        this.clock = clock;
        this.venueAdmin = venueAdmin;
        this.stations = stations;
    }

    // ---- create a venue with its first owner ----

    private record TableSpec(String name, String area, int seats) {}

    /** Hashing the temporary password is slow: call this from the login executor. */
    public Reply createVenue(UUID actor, Body b) throws SQLException {
        return Body.guard(() -> {
            String name = b.requiredText("name", MAX_NAME);
            String timezone = timezone(b);
            String staffCode = staffCode(b);
            JsonNode ownerNode = b.raw("owner");
            if (ownerNode == null || !ownerNode.isObject()) throw new Body.Invalid("owner");
            Body ownerBody = new Body(ownerNode);
            String ownerName = ownerBody.requiredText("displayName", MAX_NAME);
            String email = email(ownerBody);
            List<TableSpec> tables = tables(b);

            String password = temporaryPassword();
            String hash = Passwords.hash(password);
            for (int attempt = 0; attempt < ATTEMPTS; attempt++) {
                try {
                    Reply done = Sql.tx(ds, c -> insertVenue(c, actor, name, timezone, staffCode, ownerName, email,
                            password, hash, tables));
                    if (done != null) return done;
                } catch (SQLException e) {
                    // a concurrent request took the staff code or the e-mail: look again
                    if (!"23505".equals(e.getSQLState())) throw e;
                }
            }
            throw new SQLException("could not create the venue after " + ATTEMPTS + " attempts");
        });
    }

    /** Null means the generated staff code was taken just now: the caller draws another. */
    private Reply insertVenue(
            Connection c, UUID actor, String name, String timezone, String requestedCode, String ownerName, String email,
            String password, String hash, List<TableSpec> tables) throws SQLException {
        String code = requestedCode != null ? requestedCode : VenueAdmin.randomCode(VenueAdmin.STAFF_CODE_LENGTH);
        if (Sql.exists(c, "select 1 from venue where upper(staff_code) = ?", code)) {
            return requestedCode != null ? Reply.conflict("staff_code_taken") : null;
        }
        Instant now = clock.instant();
        record Existing(UUID id, boolean disabled, String displayName) {}
        Existing existing = Sql.first(c, "select id, disabled, display_name from app_user where lower(email) = ? for update",
                rs -> new Existing(rs.getObject(1, UUID.class), rs.getBoolean(2), rs.getString(3)), email);
        if (existing != null && existing.disabled()) return Reply.conflict("user_disabled");

        UUID venueId = UUID.randomUUID();
        Sql.exec(c, "insert into venue (id, name, timezone, staff_code, created_at) values (?, ?, ?, ?, ?)",
                venueId, name, timezone, code, now);
        UUID userId;
        if (existing == null) {
            userId = UUID.randomUUID();
            Sql.exec(c, "insert into app_user (id, email, display_name, password_hash, created_at) values (?, ?, ?, ?, ?)",
                    userId, email, ownerName, hash, now);
        } else {
            userId = existing.id();
        }
        Sql.exec(c, "insert into membership (user_id, venue_id, role, created_at) values (?, ?, 'owner', ?)",
                userId, venueId, now);
        List<NewTable> created = insertTables(c, venueId, tables);
        // no password, no hash: the audit row says who the owner is and what was created
        Auth.audit(c, now, actor, "admin.venue_create", venueId, Map.of(
                "name", name, "staffCode", code, "ownerUserId", userId, "existingUser", existing != null,
                "tables", created.size()));
        return Reply.created(new VenueCreated(
                new NewVenue(venueId, name, timezone, code),
                new NewOwner(userId, existing == null ? ownerName : existing.displayName(), email, existing != null,
                        existing == null ? password : null),
                created));
    }

    private static List<NewTable> insertTables(Connection c, UUID venueId, List<TableSpec> tables) throws SQLException {
        record Area(UUID id, String name) {}
        Map<String, Area> areas = new HashMap<>(); // lower-case name -> the area, named as its first table spelled it
        List<NewTable> out = new ArrayList<>();
        int order = 0;
        for (TableSpec t : tables) {
            order++;
            Area area = areas.get(t.area().toLowerCase(Locale.ROOT));
            if (area == null) {
                area = new Area(UUID.randomUUID(), t.area());
                areas.put(t.area().toLowerCase(Locale.ROOT), area);
                Sql.exec(c, "insert into area (id, venue_id, name, sort_order) values (?, ?, ?, ?)",
                        area.id(), venueId, area.name(), areas.size());
            }
            UUID id = UUID.randomUUID();
            String token = Sql.first(c, "insert into dining_table (id, venue_id, area_id, label, seats, sort_order)"
                    + " values (?, ?, ?, ?, ?, ?) returning qr_token", rs -> rs.getString(1),
                    id, venueId, area.id(), t.name(), t.seats(), order);
            Sql.exec(c, "insert into table_state (table_id, state) values (?, 'free')", id);
            out.add(new NewTable(id, t.name(), area.name(), t.seats(), token));
        }
        return out;
    }

    private static String timezone(Body b) {
        String tz = b.optionalText("timezone", 60);
        if (tz == null || tz.isEmpty()) return DEFAULT_TIMEZONE;
        // a known zone id only: ZoneId.of would also take offsets like "+05:00"
        if (!ZoneId.getAvailableZoneIds().contains(tz)) throw new Body.Invalid("timezone");
        return tz;
    }

    private static String staffCode(Body b) {
        String code = b.optionalText("staffCode", 40);
        if (code == null || code.isEmpty()) return null;
        if (!STAFF_CODE.matcher(code).matches()) throw new Body.Invalid("staffCode");
        return code.toUpperCase(Locale.ROOT);
    }

    private static String email(Body b) {
        String email = Auth.normaliseEmail(b.requiredText("email", MAX_EMAIL));
        if (!EMAIL.matcher(email).matches()) throw new Body.Invalid("email");
        return email;
    }

    private static List<TableSpec> tables(Body b) {
        JsonNode node = b.raw("tables");
        if (node == null || node.isNull()) return List.of();
        if (!node.isArray() || node.size() > MAX_TABLES) throw new Body.Invalid("tables");
        List<TableSpec> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (JsonNode n : node) {
            if (!n.isObject()) throw new Body.Invalid("tables");
            try {
                Body t = new Body(n);
                String name = t.requiredText("name", MAX_TABLE_NAME);
                String area = t.optionalText("area", MAX_TABLE_NAME);
                Long seats = t.integer("seats", 1, MAX_SEATS);
                if (!seen.add(name.toLowerCase(Locale.ROOT))) throw new Body.Invalid("tables");
                out.add(new TableSpec(name, area == null || area.isEmpty() ? DEFAULT_AREA : area,
                        seats == null ? DEFAULT_SEATS : seats.intValue()));
            } catch (Body.Invalid e) {
                throw new Body.Invalid("tables");
            }
        }
        return out;
    }

    static String temporaryPassword() {
        StringBuilder sb = new StringBuilder(TEMP_PASSWORD_LENGTH);
        for (int i = 0; i < TEMP_PASSWORD_LENGTH; i++) sb.append(PASSWORD_ALPHABET.charAt(RANDOM.nextInt(PASSWORD_ALPHABET.length())));
        return sb.toString();
    }

    // ---- venues ----

    private static final String VENUE_SELECT = "select v.id, v.name, v.timezone, v.lifecycle, v.staff_code, v.created_at,"
            + " (select max(e.occurred_at) from table_event e where e.venue_id = v.id) as last_event,"
            + " (select max(t.created_at) from task t where t.venue_id = v.id) as last_task from venue v";

    private record VenueBase(UUID id, String name, String timezone, String lifecycle, String staffCode, Instant createdAt,
            Instant lastActivity) {}

    private static VenueBase venueBase(java.sql.ResultSet rs) throws SQLException {
        Instant event = Sql.instant(rs, "last_event");
        Instant task = Sql.instant(rs, "last_task");
        Instant last = event == null ? task : task == null ? event : event.isAfter(task) ? event : task;
        return new VenueBase(rs.getObject("id", UUID.class), rs.getString("name"), rs.getString("timezone"),
                rs.getString("lifecycle"), rs.getString("staff_code"), Sql.instant(rs, "created_at"), last);
    }

    public List<VenueRow> listVenues() throws SQLException {
        List<Incident> incidents = incidents();
        Map<UUID, Integer> incidentCounts = new HashMap<>();
        for (Incident i : incidents) incidentCounts.merge(i.venueId(), 1, Integer::sum);
        try (Connection c = ds.getConnection()) {
            List<VenueBase> venues = Sql.query(c, VENUE_SELECT + " order by lower(v.name), v.id", PlatformAdmin::venueBase);
            Map<UUID, List<OwnerRef>> owners = new HashMap<>();
            Sql.query(c, "select m.venue_id, u.id, u.display_name, u.email from membership m join app_user u on u.id = m.user_id"
                    + " where m.role = 'owner' and m.disabled_at is null order by u.display_name, u.id",
                    rs -> owners.computeIfAbsent(rs.getObject(1, UUID.class), k -> new ArrayList<>())
                            .add(new OwnerRef(rs.getObject(2, UUID.class), rs.getString(3), rs.getString(4))));
            Map<UUID, StationCounts> counts = stationCounts(c);
            List<VenueRow> out = new ArrayList<>();
            for (VenueBase v : venues) {
                out.add(new VenueRow(v.id(), v.name(), v.timezone(), v.lifecycle(), v.staffCode(),
                        owners.getOrDefault(v.id(), List.of()), counts.getOrDefault(v.id(), new StationCounts(0, 0, 0)),
                        v.lastActivity(), incidentCounts.getOrDefault(v.id(), 0), v.createdAt()));
            }
            return out;
        }
    }

    /** Null when the venue does not exist. */
    public VenueDetail venue(UUID id) throws SQLException {
        try (Connection c = ds.getConnection()) {
            VenueBase v = Sql.first(c, VENUE_SELECT + " where v.id = ?", PlatformAdmin::venueBase, id);
            if (v == null) return null;
            List<String> languages = Sql.first(c, "select languages from venue where id = ?",
                    rs -> List.of((String[]) rs.getArray(1).getArray()), id);
            int tables = Sql.first(c, "select count(*) from dining_table where venue_id = ? and active", rs -> rs.getInt(1), id);
            int items = Sql.first(c, "select count(*) from menu_item where venue_id = ? and deleted_at is null",
                    rs -> rs.getInt(1), id);
            List<MemberRow> members = Sql.query(c, "select u.id, u.display_name, u.email, m.role,"
                    + " (m.disabled_at is not null or u.disabled) from membership m join app_user u on u.id = m.user_id"
                    + " where m.venue_id = ? order by case m.role when 'owner' then 0 when 'manager' then 1 else 2 end,"
                    + " u.display_name, u.id",
                    rs -> new MemberRow(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getString(4),
                            rs.getBoolean(5)), id);
            List<Incident> incidents = incidents(id, v.name());
            return new VenueDetail(v.id(), v.name(), v.timezone(), v.lifecycle(), v.staffCode(), languages, v.createdAt(),
                    tables, items, members, stationCounts(c).getOrDefault(id, new StationCounts(0, 0, 0)),
                    stations.list(id), v.lastActivity(), incidents);
        }
    }

    private Map<UUID, StationCounts> stationCounts(Connection c) throws SQLException {
        Instant cutoff = clock.instant().minus(Duration.ofMinutes(VenueAdmin.STATION_STALE_MINUTES));
        Map<UUID, StationCounts> out = new HashMap<>();
        Sql.query(c, "select venue_id, count(*) filter (where revoked_at is null and last_seen_at >= ?),"
                + " count(*) filter (where revoked_at is null and last_seen_at < ?),"
                + " count(*) filter (where revoked_at is not null) from station group by venue_id",
                rs -> out.put(rs.getObject(1, UUID.class), new StationCounts(rs.getInt(2), rs.getInt(3), rs.getInt(4))),
                cutoff, cutoff);
        return out;
    }

    // ---- pairing code ----

    /** Same answer as the owner endpoint (and the same {@code station.pairing_code} audit row, with the admin as actor). */
    public Reply createPairingCode(UUID venue, UUID actor) throws SQLException {
        try (Connection c = ds.getConnection()) {
            if (!Sql.exists(c, "select 1 from venue where id = ?", venue)) return Reply.notFound("venue_not_found");
        }
        return stations.createCode(venue, actor);
    }

    // ---- incidents ----

    /**
     * Derived, never stored: the owner's Alerts of every venue, flattened. {@code task_escalated}: a task that went
     * past its escalation threshold and nobody has taken (since = when it was created); {@code table_stuck}: a table
     * in bill_requested or needs_clearing longer than the venue's limit; {@code station_offline}: a paired, unrevoked
     * station not seen for more than 5 minutes; {@code sync_event_refused}: an event a station sent that the cloud
     * refused, for 7 days. Oldest first.
     */
    public List<Incident> incidents() throws SQLException {
        Map<UUID, String> names = new LinkedHashMap<>();
        try (Connection c = ds.getConnection()) {
            Sql.query(c, "select id, name from venue order by lower(name), id",
                    rs -> names.put(rs.getObject(1, UUID.class), rs.getString(2)));
        }
        List<Incident> out = new ArrayList<>();
        for (Map.Entry<UUID, String> v : names.entrySet()) out.addAll(incidents(v.getKey(), v.getValue()));
        out.sort(Comparator.comparing(Incident::since).thenComparing(Incident::venueName).thenComparing(Incident::kind));
        return out;
    }

    private List<Incident> incidents(UUID venue, String venueName) throws SQLException {
        ManageViews.Alerts alerts = venueAdmin.alerts(venue);
        List<Incident> out = new ArrayList<>();
        for (Views.TaskView t : alerts.escalatedTasks()) {
            Map<String, Object> d = new LinkedHashMap<>();
            d.put("taskId", t.id());
            d.put("tableId", t.tableId());
            d.put("tableName", t.tableName());
            d.put("type", t.type());
            d.put("priority", t.priority());
            d.put("escalationLevel", t.escalationLevel());
            out.add(new Incident(venue, venueName, "task_escalated", t.createdAt(), d));
        }
        for (ManageViews.StuckTable t : alerts.tables()) {
            Map<String, Object> d = new LinkedHashMap<>();
            d.put("tableId", t.tableId());
            d.put("tableName", t.tableName());
            d.put("state", t.state());
            d.put("minutes", t.minutes());
            out.add(new Incident(venue, venueName, "table_stuck", t.since(), d));
        }
        for (ManageViews.StaleStation s : alerts.stations()) {
            Map<String, Object> d = new LinkedHashMap<>();
            d.put("stationId", s.id());
            d.put("name", s.name());
            d.put("minutes", s.minutes());
            out.add(new Incident(venue, venueName, "station_offline", s.lastSeen(), d));
        }
        // events a station sent that the cloud had to refuse (kept in the station's log, see StationSync), last 7 days
        try (Connection c = ds.getConnection()) {
            Sql.query(c, "select e.received_at, e.station_id, e.id, e.seq, e.type, e.refusal_code, e.refusal_field"
                    + " from station_event e join station s on s.id = e.station_id where s.venue_id = ? and e.status = 'refused'"
                    + " and e.received_at > ? order by e.received_at, e.seq", rs -> {
                        Map<String, Object> d = new LinkedHashMap<>();
                        d.put("stationId", rs.getObject(2, UUID.class));
                        d.put("eventId", rs.getObject(3, UUID.class));
                        d.put("seq", rs.getLong(4));
                        d.put("type", rs.getString(5));
                        d.put("code", rs.getString(6));
                        d.put("field", rs.getString(7));
                        out.add(new Incident(venue, venueName, "sync_event_refused", Sql.instant(rs, "received_at"), d));
                        return null;
                    }, venue, clock.instant().minus(REFUSED_WINDOW));
        }
        return out;
    }

    /** How long a refused station event stays an incident. */
    static final Duration REFUSED_WINDOW = Duration.ofDays(7);

    // ---- menu import ----

    /** The menu changed under the import (a category it needs was deleted): nothing was written. */
    private static final class MenuChanged extends RuntimeException {
        MenuChanged() {
            super("menu_changed", null, false, false);
        }
    }

    /**
     * Checks the CSV and, unless {@code dryRun}, writes it: missing categories by (case-insensitive) name, items
     * appended after what the category already holds, nothing deleted or changed. A row whose category and name_sq
     * (ignoring case) already exist among the venue's live items is skipped and listed in {@code skipped}, so
     * applying the same file again, say after a timeout, adds nothing; the same dish twice in one file is an error.
     * All or nothing in one transaction, with the venue row locked so two imports cannot interleave their sort
     * orders and the categories it uses locked {@code for share}, so a concurrent category delete waits for the
     * commit instead of leaving new items in a deleted category. A dry run always answers 200 with the report;
     * an apply with errors answers 422 with the same report and writes nothing.
     */
    public Reply importMenu(UUID venue, UUID actor, byte[] csv, boolean dryRun) throws SQLException {
        String text = MenuCsv.decode(csv);
        if (text == null) return Reply.invalid("invalid_encoding");
        MenuCsv.Parsed parsed = MenuCsv.parse(text);
        try {
            return Sql.tx(ds, c -> importMenu(c, venue, actor, parsed, dryRun));
        } catch (MenuChanged e) {
            return Reply.conflict("menu_changed");
        }
    }

    private Reply importMenu(Connection c, UUID venue, UUID actor, MenuCsv.Parsed parsed, boolean dryRun)
            throws SQLException {
        if (Sql.first(c, "select 1 from venue where id = ? for update", rs -> 1, venue) == null) {
            return Reply.notFound("venue_not_found");
        }
        boolean ok = parsed.errors().isEmpty();
        int categoriesToCreate = 0;
        int itemsToCreate = 0;
        List<AdminViews.SkippedRow> skipped = new ArrayList<>();
        if (ok) {
            Map<String, UUID> existing = new HashMap<>();
            Sql.query(c, "select id, name from menu_category where venue_id = ? and deleted_at is null for share",
                    rs -> existing.put(key(rs.getString(2)), rs.getObject(1, UUID.class)), venue);
            Set<String> present = new HashSet<>();
            Sql.query(c, "select c.name, i.name from menu_item i join menu_category c on c.id = i.category_id"
                    + " where i.venue_id = ? and i.deleted_at is null and c.deleted_at is null",
                    rs -> present.add(MenuCsv.key(rs.getString(1), rs.getString(2))), venue);
            List<MenuCsv.Item> toCreate = new ArrayList<>();
            for (MenuCsv.Item i : parsed.items()) {
                if (present.contains(MenuCsv.key(i))) {
                    skipped.add(new AdminViews.SkippedRow(i.line(), i.category(), i.nameSq()));
                } else {
                    toCreate.add(i);
                }
            }
            Map<String, String> fresh = new LinkedHashMap<>(); // key -> name, in file order
            for (MenuCsv.Item i : toCreate) {
                if (!existing.containsKey(key(i.category()))) fresh.putIfAbsent(key(i.category()), i.category());
            }
            categoriesToCreate = fresh.size();
            itemsToCreate = toCreate.size();
            if (!dryRun) write(c, venue, toCreate, existing, fresh);
        }
        Auth.audit(c, clock.instant(), actor, "admin.menu_import", venue, Map.of(
                "dryRun", dryRun, "ok", ok, "rows", parsed.rows(), "categoriesToCreate", categoriesToCreate,
                "itemsToCreate", itemsToCreate, "skipped", skipped.size(), "errors", parsed.errors().size()));
        ImportResult result = new ImportResult(ok, dryRun, ok && !dryRun, parsed.rows(), categoriesToCreate,
                itemsToCreate, skipped, parsed.errors(), parsed.errorsTruncated());
        return dryRun || ok ? Reply.ok(result) : new Reply(422, result);
    }

    private static String key(String name) {
        return name.trim().toLowerCase(Locale.ROOT);
    }

    private static void write(
            Connection c, UUID venue, List<MenuCsv.Item> items, Map<String, UUID> categories, Map<String, String> fresh)
            throws SQLException {
        int sort = Sql.first(c, "select coalesce(max(sort_order), 0) from menu_category where venue_id = ? and deleted_at is null",
                rs -> rs.getInt(1), venue);
        for (Map.Entry<String, String> e : fresh.entrySet()) {
            UUID id = UUID.randomUUID();
            Sql.exec(c, "insert into menu_category (id, venue_id, name, sort_order) values (?, ?, ?, ?)",
                    id, venue, e.getValue(), ++sort);
            categories.put(e.getKey(), id);
        }
        Map<UUID, Integer> last = new HashMap<>(); // category -> sort order of its last item
        for (MenuCsv.Item i : items) {
            UUID category = categories.get(key(i.category()));
            Integer known = last.get(category);
            int order = (known != null ? known : Sql.first(c,
                    "select coalesce(max(sort_order), 0) from menu_item where category_id = ? and deleted_at is null",
                    rs -> rs.getInt(1), category)) + 1;
            last.put(category, order);
            // checked again at the insert: the category must still be live, or the whole import is undone
            int inserted = Sql.exec(c, "insert into menu_item (id, venue_id, category_id, name, name_en, price_e4,"
                    + " vat_letter, available, sort_order) select ?, ?, id, ?, ?, ?, ?, ?, ? from menu_category"
                    + " where id = ? and venue_id = ? and deleted_at is null", UUID.randomUUID(), venue, i.nameSq(),
                    i.nameEn(), i.priceE4(), i.vat(), i.available(), order, category, venue);
            if (inserted != 1) throw new MenuChanged();
        }
    }

    // ---- users ----

    /**
     * Disables the account everywhere: it cannot sign in, every session it holds is revoked in the same
     * transaction (the caller then closes its sockets). Idempotent. An admin cannot disable themselves, and the last
     * active admin cannot be disabled (409 {@code last_admin}).
     */
    public Reply disableUser(UUID actor, UUID userId) throws SQLException {
        return Sql.tx(ds, c -> {
            // one at a time: two admins disabling each other must not both pass the "someone is left" check
            Sql.query(c, "select pg_advisory_xact_lock(hashtext(?))", rs -> 1, "admins");
            record Target(boolean admin, boolean disabled) {}
            Target t = Sql.first(c, "select is_admin, disabled from app_user where id = ? for update",
                    rs -> new Target(rs.getBoolean(1), rs.getBoolean(2)), userId);
            if (t == null) return Reply.notFound("user_not_found");
            if (userId.equals(actor)) return Reply.conflict("cannot_disable_self");
            if (t.admin() && !t.disabled() && Sql.first(c, "select count(*) from app_user where is_admin and not disabled"
                    + " and id <> ?", rs -> rs.getLong(1), userId) == 0) {
                return Reply.conflict("last_admin");
            }
            Instant now = clock.instant();
            Sql.exec(c, "update app_user set disabled = true where id = ?", userId);
            int revoked = Auth.exec(c, "update session set revoked_at = ? where user_id = ? and revoked_at is null",
                    Auth.ts(now), userId);
            Auth.audit(c, now, actor, "admin.user_disable", null, Map.of("userId", userId, "sessionsRevoked", revoked));
            return Reply.ok(new DisabledUser(userId, revoked));
        });
    }

    /** Re-enables a disabled user. They sign in again with their old credentials; no session comes back. */
    public Reply enableUser(UUID actor, UUID userId) throws SQLException {
        return Sql.tx(ds, c -> {
            Boolean disabled = Sql.first(c, "select disabled from app_user where id = ? for update",
                    rs -> rs.getBoolean(1), userId);
            if (disabled == null) return Reply.notFound("user_not_found");
            if (disabled) {
                Sql.exec(c, "update app_user set disabled = false where id = ?", userId);
                Auth.audit(c, clock.instant(), actor, "admin.user_enable", null, Map.of("userId", userId));
            }
            return Reply.ok(new AdminViews.EnabledUser(userId, disabled));
        });
    }

    /**
     * Gives an owner a new temporary password, shown in the response and nowhere else (not the audit row, not a log).
     * Their sessions end, and a lockout from failed logins is lifted, so they can sign in with it at once. Only for
     * a user who owns a venue and is not a platform admin (admins have their own factors). Hashing is slow: call it
     * from the login executor.
     */
    public Reply resetOwnerPassword(UUID actor, UUID userId) throws SQLException {
        String password = temporaryPassword();
        String hash = Passwords.hash(password);
        return Sql.tx(ds, c -> {
            record Target(String email, boolean admin, boolean disabled) {}
            Target t = Sql.first(c, "select email, is_admin, disabled from app_user where id = ? for update",
                    rs -> new Target(rs.getString(1), rs.getBoolean(2), rs.getBoolean(3)), userId);
            if (t == null) return Reply.notFound("user_not_found");
            if (t.admin()) return Reply.conflict("cannot_reset_admin");
            if (t.email() == null || !Sql.exists(c, "select 1 from membership where user_id = ? and role = 'owner'", userId)) {
                return Reply.conflict("not_an_owner");
            }
            if (t.disabled()) return Reply.conflict("user_disabled");
            Instant now = clock.instant();
            Sql.exec(c, "update app_user set password_hash = ? where id = ?", hash, userId);
            int revoked = Auth.exec(c, "update session set revoked_at = ? where user_id = ? and revoked_at is null",
                    Auth.ts(now), userId);
            Auth.clearLockout(c, "email:" + Auth.normaliseEmail(t.email()));
            Auth.audit(c, now, actor, "admin.owner_password_reset", null,
                    Map.of("userId", userId, "sessionsRevoked", revoked));
            return Reply.ok(new AdminViews.PasswordReset(userId, t.email(), password, revoked));
        });
    }
}
