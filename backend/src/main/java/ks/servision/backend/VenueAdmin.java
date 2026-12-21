package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import ks.servision.backend.ManageViews.AcceptTime;
import ks.servision.backend.ManageViews.Alerts;
import ks.servision.backend.ManageViews.QrMisuse;
import ks.servision.backend.ManageViews.EscalationMs;
import ks.servision.backend.ManageViews.Qr;
import ks.servision.backend.ManageViews.StaffCodeBody;
import ks.servision.backend.ManageViews.StaleStation;
import ks.servision.backend.ManageViews.StuckTable;
import ks.servision.backend.ManageViews.Today;

/**
 * Venue settings, QR tokens, and the owner's read models (Today, Alerts). Settings and QR changes are the
 * ones that touch live state, so the venue's TaskRouter runs them (see TaskRouter.UpdateSettings, RotateQr).
 */
public final class VenueAdmin {
    /** No 0/O, 1/I/L: codes are read aloud and typed by hand. */
    static final String SAFE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    static final int STAFF_CODE_LENGTH = 6;
    static final int STATION_STALE_MINUTES = 5;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern LANGUAGE = Pattern.compile("[a-z]{2}");
    private static final int MAX_NAME = 80;
    private static final int MIN_THRESHOLD_MS = 1000;
    private static final int MAX_THRESHOLD_MS = 86_400_000;

    private final DataSource ds;
    private final Clock clock;
    private final Escalation defaults;
    private final Repository repo;

    public VenueAdmin(DataSource ds, Clock clock, Escalation defaults) {
        this.ds = ds;
        this.clock = clock;
        this.defaults = defaults;
        this.repo = new Repository(ds);
    }

    // ---- settings ----

    public ManageViews.Settings settings(UUID venue) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return settings(c, venue);
        }
    }

    private ManageViews.Settings settings(Connection c, UUID venue) throws SQLException {
        return Sql.first(c, "select name, timezone, staff_code, languages, escalation_high_ms, escalation_medium_ms,"
                + " escalation_low_ms, table_alert_minutes from venue where id = ?", rs -> {
                    Escalation effective = defaults.withOverrides(
                            (Integer) rs.getObject(5), (Integer) rs.getObject(6), (Integer) rs.getObject(7));
                    return new ManageViews.Settings(rs.getString(1), rs.getString(2), rs.getString(3),
                            List.of((String[]) rs.getArray(4).getArray()), ms(effective), ms(defaults), rs.getInt(8));
                }, venue);
    }

    private static EscalationMs ms(Escalation e) {
        return new EscalationMs((int) e.high().toMillis(), (int) e.medium().toMillis(), (int) e.low().toMillis());
    }

    /** The thresholds a venue's router should use now: the defaults with the venue's overrides applied. */
    public Escalation effectiveEscalation(UUID venue) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return Sql.first(c, "select escalation_high_ms, escalation_medium_ms, escalation_low_ms from venue where id = ?",
                    rs -> defaults.withOverrides((Integer) rs.getObject(1), (Integer) rs.getObject(2),
                            (Integer) rs.getObject(3)), venue);
        }
    }

    /**
     * Partial update: absent fields stay. {@code escalationMs} holds {@code high}, {@code medium}, {@code low};
     * a number sets that threshold, an explicit null goes back to the server default.
     */
    public Reply updateSettings(UUID venue, UUID actor, Body b) throws SQLException {
        return Body.guard(() -> {
            String name = b.has("name") ? b.requiredText("name", MAX_NAME) : null;
            List<String> languages = languages(b);
            Long alert = b.integer("tableAlertMinutes", 1, 240);
            JsonNode esc = b.raw("escalationMs");
            if (esc != null && !esc.isObject()) throw new Body.Invalid("escalationMs");
            Body e = new Body(esc == null ? Json.MAPPER.createObjectNode() : esc);
            Long[] ms = new Long[3];
            String[] priorities = {"high", "medium", "low"};
            for (int i = 0; i < 3; i++) ms[i] = e.integer(priorities[i], MIN_THRESHOLD_MS, MAX_THRESHOLD_MS);
            return Sql.tx(ds, c -> {
                Map<String, Object> changed = new LinkedHashMap<>();
                if (name != null) changed.put("name", name);
                if (languages != null) changed.put("languages", languages);
                if (alert != null) changed.put("tableAlertMinutes", alert);
                for (int i = 0; i < 3; i++) {
                    if (e.has(priorities[i])) changed.put("escalation_" + priorities[i] + "_ms", ms[i]);
                }
                Sql.exec(c, "update venue set name = coalesce(?, name), languages = coalesce(?, languages),"
                        + " table_alert_minutes = coalesce(?, table_alert_minutes),"
                        + " escalation_high_ms = case when ? then ? else escalation_high_ms end,"
                        + " escalation_medium_ms = case when ? then ? else escalation_medium_ms end,"
                        + " escalation_low_ms = case when ? then ? else escalation_low_ms end where id = ?",
                        name, languages == null ? null : c.createArrayOf("text", languages.toArray()),
                        alert == null ? null : alert.intValue(),
                        e.has("high"), ms[0] == null ? null : ms[0].intValue(),
                        e.has("medium"), ms[1] == null ? null : ms[1].intValue(),
                        e.has("low"), ms[2] == null ? null : ms[2].intValue(), venue);
                Auth.audit(c, clock.instant(), actor, "settings.update", venue, changed);
                return Reply.ok(settings(c, venue));
            });
        });
    }

    private static List<String> languages(Body b) {
        JsonNode v = b.raw("languages");
        if (v == null || v.isNull()) return null;
        if (!v.isArray() || v.isEmpty() || v.size() > 4) throw new Body.Invalid("languages");
        Set<String> out = new LinkedHashSet<>();
        for (JsonNode n : v) {
            if (!n.isTextual() || !LANGUAGE.matcher(n.asText()).matches() || !out.add(n.asText())) {
                throw new Body.Invalid("languages");
            }
        }
        return List.copyOf(out);
    }

    /** A new random staff code (the old one stops working for logins at once; open sessions stay). */
    public Reply rotateStaffCode(UUID venue, UUID actor) throws SQLException {
        for (int attempt = 0; attempt < 20; attempt++) {
            String code = randomCode(STAFF_CODE_LENGTH);
            try {
                Reply done = Sql.tx(ds, c -> {
                    if (Sql.exists(c, "select 1 from venue where upper(staff_code) = ?", code)) return null;
                    Sql.exec(c, "update venue set staff_code = ? where id = ?", code, venue);
                    Auth.audit(c, clock.instant(), actor, "settings.staff_code_rotate", venue, Map.of());
                    return Reply.ok(new StaffCodeBody(code));
                });
                if (done != null) return done;
            } catch (SQLException e) {
                if (!"23505".equals(e.getSQLState())) throw e; // a concurrent rotation took the code: try another
            }
        }
        throw new SQLException("no free staff code after 20 attempts");
    }

    static String randomCode(int length) {
        StringBuilder sb = new StringBuilder(length);
        for (int i = 0; i < length; i++) sb.append(SAFE_ALPHABET.charAt(RANDOM.nextInt(SAFE_ALPHABET.length())));
        return sb.toString();
    }

    // ---- QR ----

    public List<Qr> qr(UUID venue) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return Sql.query(c, "select d.id, d.label, a.name, d.qr_token from dining_table d join area a on a.id = d.area_id"
                    + " where d.venue_id = ? and d.active order by a.sort_order, d.sort_order, d.label",
                    rs -> new Qr(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getString(4)), venue);
        }
    }

    /** A new random token; the old one stops resolving at once. */
    public Reply rotateQr(UUID venue, UUID tableId, UUID actor) throws SQLException {
        byte[] raw = new byte[16];
        RANDOM.nextBytes(raw);
        String token = HexFormat.of().formatHex(raw);
        return Sql.tx(ds, c -> {
            Qr qr = Sql.first(c, "update dining_table d set qr_token = ? from area a where d.id = ? and d.venue_id = ?"
                    + " and d.active and a.id = d.area_id returning d.id, d.label, a.name, d.qr_token",
                    rs -> new Qr(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getString(4)),
                    token, tableId, venue);
            if (qr == null) return Reply.notFound("table_not_found");
            Auth.audit(c, clock.instant(), actor, "qr.rotate", venue, Map.of("tableId", tableId));
            return Reply.ok(qr);
        });
    }

    // ---- today ----

    /**
     * Numbers for one local day of the venue (its timezone, Europe/Belgrade by default): the day runs from local
     * midnight to the next, so it is 23 or 25 hours long when the clocks change.
     * <ul>
     *   <li>orders, items, revenue: guest orders placed that day;</li>
     *   <li>guest calls and bill requests: {@code service.call} and {@code service.bill} events;</li>
     *   <li>time to accept: tasks created that day and since accepted (median and p90, seconds);</li>
     *   <li>escalations: tasks created that day that escalated at least once;</li>
     *   <li>tables turned: visits ended that day, i.e. bills brought ({@code staff.guests_left}) and overrides of an
     *       occupied table to free or needs_clearing.</li>
     * </ul>
     */
    public Today today(UUID venue, LocalDate date) throws SQLException {
        try (Connection c = ds.getConnection()) {
            String tz = Sql.first(c, "select timezone from venue where id = ?", rs -> rs.getString(1), venue);
            ZoneId zone = ZoneId.of(tz);
            LocalDate day = date != null ? date : LocalDate.ofInstant(clock.instant(), zone);
            Instant from = day.atStartOfDay(zone).toInstant();
            Instant to = day.plusDays(1).atStartOfDay(zone).toInstant();

            long[] orders = Sql.first(c, "select count(*), coalesce(sum(o.total_e4), 0),"
                    + " coalesce(sum((select sum(l.quantity) from order_line l where l.order_id = o.id)), 0)"
                    + " from guest_order o join tab t on t.id = o.tab_id"
                    + " where t.venue_id = ? and o.placed_at >= ? and o.placed_at < ?",
                    rs -> new long[] {rs.getLong(1), rs.getLong(2), rs.getLong(3)}, venue, from, to);
            long[] events = Sql.first(c, "select count(*) filter (where type = 'service.call'),"
                    + " count(*) filter (where type = 'service.bill'),"
                    + " count(*) filter (where type = 'staff.guests_left' or (type = 'staff.override'"
                    + "   and payload->>'to' in ('free', 'needs_clearing')"
                    + "   and payload->>'from' not in ('free', 'needs_clearing')))"
                    + " from table_event where venue_id = ? and occurred_at >= ? and occurred_at < ?",
                    rs -> new long[] {rs.getLong(1), rs.getLong(2), rs.getLong(3)}, venue, from, to);
            Object[] tasks = Sql.first(c, "select count(accepted_at),"
                    + " percentile_cont(0.5) within group (order by extract(epoch from accepted_at - created_at)),"
                    + " percentile_cont(0.9) within group (order by extract(epoch from accepted_at - created_at)),"
                    + " count(*) filter (where escalation_level > 0)"
                    + " from task where venue_id = ? and created_at >= ? and created_at < ?",
                    rs -> new Object[] {rs.getLong(1), rs.getObject(2), rs.getObject(3), rs.getLong(4)}, venue, from, to);
            return new Today(day.toString(), tz, from, to, orders[0], orders[2], orders[1], events[0], events[1],
                    new AcceptTime((Long) tasks[0], round((Double) tasks[1]), round((Double) tasks[2])),
                    (Long) tasks[3], events[2]);
        }
    }

    private static Double round(Double seconds) {
        return seconds == null ? null : Math.round(seconds * 10) / 10.0;
    }

    // ---- alerts ----

    public Alerts alerts(UUID venue) throws SQLException {
        Instant now = clock.instant();
        try (Connection c = ds.getConnection()) {
            int tableMinutes = Sql.first(c, "select table_alert_minutes from venue where id = ?", rs -> rs.getInt(1), venue);
            List<Views.TaskView> escalated = repo.listTasks(venue, List.of("escalated"));
            List<StuckTable> tables = Sql.query(c, "select d.id, d.label, s.state, s.since from dining_table d"
                    + " join table_state s on s.table_id = d.id where d.venue_id = ? and d.active"
                    + " and s.state in ('bill_requested', 'needs_clearing') and s.since <= ? order by s.since, d.label",
                    rs -> {
                        Instant since = Sql.instant(rs, "since");
                        return new StuckTable(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), since,
                                Duration.between(since, now).toMinutes());
                    }, venue, now.minus(Duration.ofMinutes(tableMinutes)));
            List<StaleStation> stations = Sql.query(c, "select id, name, last_seen_at from station"
                    + " where venue_id = ? and revoked_at is null and last_seen_at < ? order by last_seen_at",
                    rs -> {
                        Instant seen = Sql.instant(rs, "last_seen_at");
                        return new StaleStation(rs.getObject(1, UUID.class), rs.getString(2), seen,
                                Duration.between(seen, now).toMinutes());
                    }, venue, now.minus(Duration.ofMinutes(STATION_STALE_MINUTES)));
            // refusals since the last rotation of the table's code: the fingerprint is what Operations stored then
            List<QrMisuse> misuse = Sql.query(c, "select d.id, d.label, count(*), min(e.occurred_at) as first_at, max(e.occurred_at) as last_at"
                    + " from table_event e join dining_table d on d.id = e.table_id"
                    + " where e.venue_id = ? and d.active and e.type = ? and e.source = 'qr'"
                    + " and e.payload->>'qr' = md5(d.qr_token) and e.occurred_at >= ?"
                    + " group by d.id, d.label order by max(e.occurred_at) desc, d.label",
                    rs -> new QrMisuse(rs.getObject(1, UUID.class), rs.getString(2), rs.getLong(3),
                            Sql.instant(rs, "first_at"), Sql.instant(rs, "last_at")),
                    venue, Operations.QR_REFUSED, now.minus(Operations.QR_VISIT_WINDOW));
            return new Alerts(escalated, tables, stations, tableMinutes, STATION_STALE_MINUTES, misuse);
        }
    }
}
