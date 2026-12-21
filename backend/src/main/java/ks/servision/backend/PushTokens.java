package ks.servision.backend;

import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.sql.DataSource;

/**
 * Expo push tokens, one per user and device ({@code POST /api/me/push-tokens}, {@code DELETE /api/me/push-tokens/{deviceId}}).
 * A token is tied to the session that registered it: signing out (or any revocation or expiry of that session) ends
 * the pushes to that device. Blocking JDBC.
 */
public final class PushTokens {
    private static final Pattern TOKEN = Pattern.compile("Expo(nent)?PushToken\\[[A-Za-z0-9_-]{8,100}\\]");
    private static final Pattern DEVICE = Pattern.compile("[A-Za-z0-9._:-]{1,100}");

    private final DataSource ds;
    private final Clock clock;

    public PushTokens(DataSource ds, Clock clock) {
        this.ds = ds;
        this.clock = clock;
    }

    public record Registered(String deviceId, String platform) {}

    /** Upsert by (user, device). The same token under another user or device moves here: a phone has one owner at a time. */
    public Reply register(Principal p, Body body) throws SQLException {
        return Body.guard(() -> {
            String token = body.requiredText("token", 200);
            String device = body.requiredText("deviceId", 100);
            String platform = body.optionalText("platform", 10);
            if (!TOKEN.matcher(token).matches()) throw new Body.Invalid("token");
            if (!DEVICE.matcher(device).matches()) throw new Body.Invalid("deviceId");
            if (platform != null && !platform.equals("ios") && !platform.equals("android")) throw new Body.Invalid("platform");
            return Sql.tx(ds, c -> {
                Instant now = clock.instant();
                Sql.exec(c, "delete from push_token where token = ? and not (user_id = ? and device_id = ?)",
                        token, p.userId(), device);
                Sql.exec(c, "insert into push_token (user_id, device_id, token, platform, session_id, created_at, updated_at)"
                        + " values (?, ?, ?, ?, ?, ?, ?) on conflict (user_id, device_id) do update set token = excluded.token,"
                        + " platform = excluded.platform, session_id = excluded.session_id, updated_at = excluded.updated_at",
                        p.userId(), device, token, platform, p.sessionId(), now, now);
                Auth.audit(c, now, p.userId(), "push_token.register", p.venueId(),
                        platform == null ? Map.of("deviceId", device) : Map.of("deviceId", device, "platform", platform));
                return Reply.ok(new Registered(device, platform));
            });
        });
    }

    /** Idempotent: removing a device that has no token is the same 204. */
    public Reply remove(Principal p, String deviceId) throws SQLException {
        return Sql.tx(ds, c -> {
            int n = Sql.exec(c, "delete from push_token where user_id = ? and device_id = ?", p.userId(), deviceId);
            if (n > 0) Auth.audit(c, clock.instant(), p.userId(), "push_token.remove", p.venueId(), Map.of("deviceId", deviceId));
            return Reply.noContent();
        });
    }

    /** Sign-out: forget the tokens this session registered. */
    static void removeForSession(Connection c, UUID sessionId) throws SQLException {
        Sql.exec(c, "delete from push_token where session_id = ?", sessionId);
    }

    /**
     * Tokens to notify for a task at a table: the users of the sections the table is in; when none of them has an
     * assigned user, every waiter of the venue. Only active members, and only tokens of a live session.
     */
    List<String> recipients(UUID venue, UUID table) throws SQLException {
        Instant now = clock.instant();
        try (Connection c = ds.getConnection()) {
            String live = " join session s on s.id = t.session_id and s.revoked_at is null and s.expires_at > ?"
                    + " join membership m on m.user_id = t.user_id and m.venue_id = ? and m.disabled_at is null";
            List<String> sectionUsers = Sql.query(c, "select distinct t.token from push_token t" + live
                    + " join section sec on sec.user_id = t.user_id and sec.venue_id = ?"
                    + " join section_table st on st.section_id = sec.id and st.table_id = ? order by t.token",
                    rs -> rs.getString(1), now, venue, venue, table);
            boolean assigned = Sql.exists(c, "select 1 from section sec join section_table st on st.section_id = sec.id"
                    + " join membership m on m.user_id = sec.user_id and m.venue_id = sec.venue_id and m.disabled_at is null"
                    + " where sec.venue_id = ? and st.table_id = ?", venue, table);
            if (assigned) return sectionUsers;
            return Sql.query(c, "select distinct t.token from push_token t" + live + " where m.role = 'waiter' order by t.token",
                    rs -> rs.getString(1), now, venue);
        }
    }
}
