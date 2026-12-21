package ks.servision.backend;

import com.fasterxml.jackson.core.JsonProcessingException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import ks.servision.backend.Views.MembershipView;
import ks.servision.backend.Views.SectionView;
import ks.servision.backend.Views.StationView;

/**
 * Logins, sessions, lockout and the audit trail. Blocking JDBC: call it from the blocking executor.
 *
 * <p>Every login attempt runs in one transaction holding a per-subject advisory lock, so concurrent
 * guesses cannot overshoot the lockout. The subject is the e-mail (owners and admins share it) or the
 * venue code (staff). Lockout is kept per subject and client address (see {@link #lockedFor}). Unknown account and wrong secret are indistinguishable to the caller, in body and in time.
 */
public final class Auth {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern TOKEN_FORMAT = Pattern.compile("[A-Za-z0-9_-]{43}");
    private static final Pattern PIN_FORMAT = Pattern.compile("\\d{4,6}");
    private static final Pattern TOTP_FORMAT = Pattern.compile("\\d{6}");
    private static final Duration ATTEMPT_RETENTION = Duration.ofDays(1);

    private final DataSource ds;
    private final AuthSettings cfg;

    public Auth(DataSource ds, AuthSettings cfg) {
        this.ds = ds;
        this.cfg = cfg;
    }

    public sealed interface Login {
        record Granted(String token, Principal principal) implements Login {}

        /** Wrong credentials or unknown account. */
        record Denied() implements Login {}

        record Locked(long retryAfterSeconds) implements Login {}
    }

    /** What a verifier decided. {@code reason} is for the audit log only, never for the caller. */
    private record Verdict(boolean ok, String reason, UUID userId, String kind, UUID venueId, boolean admin) {
        static Verdict fail(String reason) {
            return new Verdict(false, reason, null, null, null, false);
        }

        static Verdict fail(String reason, UUID venueId) {
            return new Verdict(false, reason, null, null, venueId, false);
        }
    }

    @FunctionalInterface
    private interface Verifier {
        Verdict verify(Connection c, Instant now) throws SQLException;
    }

    // ---- logins ---------------------------------------------------------------------------------

    /** The address used when the caller does not know the client's; all such logins share one lockout. */
    static final String UNKNOWN_ADDRESS = "unknown";

    public Login loginOwner(String email, String password, String address) throws SQLException {
        String mail = normaliseEmail(email);
        return attempt("email:" + mail, address, "owner", (c, now) -> {
            UserRow u = findUser(c, mail);
            boolean ok = u != null && u.passwordHash() != null
                    ? Passwords.verify(password, u.passwordHash())
                    : Passwords.verifyDummy(password);
            if (u == null) return Verdict.fail("unknown_user");
            if (!ok) return Verdict.fail("bad_password");
            if (u.disabled()) return Verdict.fail("disabled");
            return new Verdict(true, null, u.id(), "user", null, false);
        });
    }

    public Login loginAdmin(String email, String password, String totp, String address) throws SQLException {
        String mail = normaliseEmail(email);
        return attempt("email:" + mail, address, "admin", (c, now) -> {
            UserRow u = findUser(c, mail);
            boolean ok = u != null && u.passwordHash() != null
                    ? Passwords.verify(password, u.passwordHash())
                    : Passwords.verifyDummy(password);
            if (u == null) return Verdict.fail("unknown_user");
            if (!ok) return Verdict.fail("bad_password");
            if (u.disabled()) return Verdict.fail("disabled");
            if (!u.isAdmin() || u.totpSecret() == null) return Verdict.fail("not_admin");
            byte[] secret;
            try {
                secret = cfg.secrets().decrypt(u.totpSecret(), uuidBytes(u.id()));
            } catch (java.security.GeneralSecurityException e) {
                System.err.println("cannot decrypt the TOTP secret of user " + u.id() + ": wrong SERVISION_SECRET_KEY?");
                return Verdict.fail("totp_unreadable");
            }
            if (totp == null || !TOTP_FORMAT.matcher(totp).matches()) return Verdict.fail("bad_totp");
            OptionalLong step = Totp.match(secret, totp, now, u.totpLastStep());
            if (step.isEmpty()) {
                // the same code one step earlier than the last accepted one is a replay, not a typo
                return Verdict.fail(Totp.match(secret, totp, now, null).isPresent() ? "totp_replay" : "bad_totp");
            }
            // the conditional update is the replay guard when two requests race with the same code
            int moved = exec(c, "update app_user set totp_last_step = ? where id = ?"
                    + " and (totp_last_step is null or totp_last_step < ?)", step.getAsLong(), u.id(), step.getAsLong());
            if (moved == 0) return Verdict.fail("totp_replay");
            return new Verdict(true, null, u.id(), "user", null, true);
        });
    }

    /**
     * PBKDF2 verifications done per staff login, whatever the outcome. Unknown code, malformed PIN, wrong PIN and
     * success all cost this many, so timing does not reveal which venue codes exist or how many staff a venue has
     * (up to this many; a venue with more PINs than this costs proportionally more).
     */
    static final int STAFF_VERIFICATIONS = 8;

    /**
     * Venue code plus PIN. The PIN alone picks the person, so PINs must be unique within a venue: if two members
     * of the venue match the same PIN the login is refused (audited as ambiguous_pin). Every candidate is checked
     * and the work is padded with dummy verifications up to {@link #STAFF_VERIFICATIONS}.
     */
    public Login loginStaff(String venueCode, String pin, String address) throws SQLException {
        String code = venueCode.trim().toUpperCase(java.util.Locale.ROOT);
        return attempt("venue:" + code, address, "staff", (c, now) -> {
            UUID venueId = null;
            try (PreparedStatement ps = c.prepareStatement("select id from venue where upper(staff_code) = ?")) {
                ps.setString(1, code);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) venueId = rs.getObject(1, UUID.class);
                }
            }
            List<Object[]> candidates = new ArrayList<>();
            if (venueId != null) {
                String sql = "select m.user_id, p.pin_hash from staff_pin p"
                        + " join membership m on m.id = p.membership_id join app_user u on u.id = m.user_id"
                        + " where m.venue_id = ? and m.disabled_at is null and not u.disabled order by m.created_at, m.id";
                try (PreparedStatement ps = c.prepareStatement(sql)) {
                    ps.setObject(1, venueId);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) candidates.add(new Object[] {rs.getObject(1, UUID.class), rs.getString(2)});
                    }
                }
            }
            boolean formatOk = PIN_FORMAT.matcher(pin).matches();
            UUID matched = null;
            int matches = 0;
            int done = 0;
            for (Object[] cand : candidates) {
                done++;
                if (formatOk && Passwords.verify(pin, (String) cand[1])) {
                    matches++;
                    matched = (UUID) cand[0];
                }
            }
            for (; done < STAFF_VERIFICATIONS; done++) Passwords.verifyDummy(pin);

            if (venueId == null) return Verdict.fail("unknown_venue_code");
            if (matches > 1) return Verdict.fail("ambiguous_pin", venueId);
            if (matches == 0) return Verdict.fail("bad_pin", venueId);
            return new Verdict(true, null, matched, "staff", venueId, false);
        });
    }

    private Login attempt(String subject, String address, String method, Verifier verifier) throws SQLException {
        String where = lockoutAddress(address);
        String token;
        try (Connection c = ds.getConnection()) {
            c.setAutoCommit(false);
            try {
                exec(c, "select pg_advisory_xact_lock(hashtext(?))", subject);
                Instant now = cfg.clock().instant();
                exec(c, "delete from login_attempt where attempted_at < ?", ts(now.minus(ATTEMPT_RETENTION)));

                long retryAfter = lockedFor(c, subject, where, now);
                if (retryAfter > 0) {
                    audit(c, now, null, "login.locked", null, Map.of("method", method, "subject", subject));
                    c.commit();
                    return new Login.Locked(retryAfter);
                }
                Verdict v = verifier.verify(c, now);
                recordAttempt(c, subject, where, v.ok(), now);
                if (!v.ok()) {
                    audit(c, now, null, "login.failure", v.venueId(),
                            Map.of("method", method, "subject", subject, "reason", v.reason()));
                    c.commit();
                    return new Login.Denied();
                }
                Duration ttl = v.admin() ? cfg.adminSessionTtl() : cfg.sessionTtl();
                token = insertSession(c, now, v.userId(), v.kind(), v.venueId(), v.admin(), ttl).token();
                Map<String, Object> details = new LinkedHashMap<>();
                details.put("method", method);
                details.put("kind", v.kind());
                audit(c, now, v.userId(), "login.success", v.venueId(), details);
                c.commit();
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        }
        return authenticate(token).<Login>map(p -> new Login.Granted(token, p)).orElseGet(Login.Denied::new);
    }

    /**
     * Failures from one client address lock only that address for the subject ({@link AuthSettings#MAX_FAILURES}
     * within the window), so a stranger's wrong guesses cannot lock the owner out of their own account. A far higher
     * ceiling over all addresses ({@link AuthSettings#MAX_SUBJECT_FAILURES}) still stops a guess spread over many.
     * An attempt is stored once, with its subject and its own {@code address} column; the ceiling counts every row of
     * the subject, whatever the address (rows from before the column existed have none and count only there).
     */
    private static void recordAttempt(Connection c, String subject, String address, boolean ok, Instant now) throws SQLException {
        exec(c, "insert into login_attempt (subject, address, success, attempted_at) values (?, ?, ?, ?)",
                subject, address, ok, ts(now));
    }

    /** The per-address lockout key: the client address (IPv6 by its /64, as the login limiter does). */
    static String lockoutAddress(String address) {
        String key = LoginLimiter.addressKey(address);
        return key == null ? UNKNOWN_ADDRESS : key;
    }

    /** True if {@code s} has a control character (below 0x20, or DEL); such credentials are refused outright. */
    static boolean hasControlChar(String s) {
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch < 0x20 || ch == 0x7f) return true;
        }
        return false;
    }

    /** Seconds until the subject may try again from this address, or 0. Five failures within 15 minutes lock it for 5 minutes. */
    private long lockedFor(Connection c, String subject, String address, Instant now) throws SQLException {
        return Math.max(lockedFor(c, "subject = ? and address = ?", AuthSettings.MAX_FAILURES, now, subject, address),
                lockedFor(c, "subject = ?", AuthSettings.MAX_SUBJECT_FAILURES, now, subject));
    }

    private long lockedFor(Connection c, String match, int maxFailures, Instant now, String... keys) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("select count(*), max(attempted_at) from login_attempt"
                + " where " + match + " and not success and attempted_at > ?")) {
            int i = 1;
            for (String key : keys) ps.setString(i++, key);
            ps.setObject(i, ts(now.minus(AuthSettings.FAILURE_WINDOW)));
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                if (rs.getInt(1) < maxFailures) return 0;
                Instant until = rs.getObject(2, OffsetDateTime.class).toInstant().plus(AuthSettings.LOCKOUT);
                if (!until.isAfter(now)) return 0;
                long ms = Duration.between(now, until).toMillis();
                return Math.max(1, (ms + 999) / 1000);
            }
        }
    }

    /** Forgets every failure of the subject, from all addresses (an admin reset of an owner's password). */
    static void clearLockout(Connection c, String subject) throws SQLException {
        exec(c, "delete from login_attempt where subject = ?", subject);
    }

    // ---- password change ------------------------------------------------------------------------

    static final int MIN_NEW_PASSWORD = 10;
    static final int MAX_NEW_PASSWORD = 200;
    private static final int MAX_CURRENT_PASSWORD = 1024;

    /**
     * Changes the password of the session's own user. Needs the current password; wrong guesses count against the
     * same per-e-mail (and address) lockout as logins (so a stolen session cannot be used to guess it). On success every other
     * session of the user is revoked; the one that asked stays. Hashing is slow: call it from the login executor.
     * Body: {@code currentPassword}, {@code newPassword} (10 to 200 characters, not trimmed).
     */
    public Reply changePassword(Principal p, Body b, String address) throws SQLException {
        return Body.guard(() -> {
            String current = password(b, "currentPassword", 1, MAX_CURRENT_PASSWORD);
            String next = password(b, "newPassword", MIN_NEW_PASSWORD, MAX_NEW_PASSWORD);
            return Sql.tx(ds, c -> {
                record Row(String email, String hash) {}
                Row u = Sql.first(c, "select email, password_hash from app_user where id = ? and not disabled",
                        rs -> new Row(rs.getString(1), rs.getString(2)), p.userId());
                if (u == null) return Reply.error(403, "forbidden");
                String subject = u.email() == null ? "user:" + p.userId() : "email:" + normaliseEmail(u.email());
                exec(c, "select pg_advisory_xact_lock(hashtext(?))", subject);
                Instant now = cfg.clock().instant();
                String where = lockoutAddress(address);
                long retryAfter = lockedFor(c, subject, where, now);
                if (retryAfter > 0) {
                    audit(c, now, p.userId(), "login.locked", null, Map.of("method", "password_change", "subject", subject));
                    return new Reply(429, new Views.LockedBody("locked", retryAfter));
                }
                boolean ok = u.hash() != null ? Passwords.verify(current, u.hash()) : Passwords.verifyDummy(current);
                recordAttempt(c, subject, where, ok, now);
                if (!ok) {
                    audit(c, now, p.userId(), "password.change_failed", null, Map.of());
                    return Reply.error(403, "wrong_password");
                }
                exec(c, "update app_user set password_hash = ? where id = ?", Passwords.hash(next), p.userId());
                int revoked = exec(c, "update session set revoked_at = ? where user_id = ? and id <> ? and revoked_at is null",
                        ts(now), p.userId(), p.sessionId());
                // no password, no hash: the audit row only says it happened
                audit(c, now, p.userId(), "password.change", null, Map.of("sessionsRevoked", revoked));
                return Reply.ok(new Views.PasswordChanged(revoked));
            });
        });
    }

    /** A string field kept exactly as sent (passwords are not trimmed); anything else, or a bad length, is invalid. */
    private static String password(Body b, String field, int min, int max) {
        var v = b.raw(field);
        if (v == null || !v.isTextual() || v.asText().length() < min || v.asText().length() > max
                || hasControlChar(v.asText())) {
            throw new Body.Invalid(field);
        }
        return v.asText();
    }

    // ---- sessions -------------------------------------------------------------------------------

    /** Creates a session in its own transaction and returns the bearer token (never stored). For stations: user may be null. */
    public String issueSession(UUID userId, String kind, UUID venueId, boolean admin, Duration ttl) throws SQLException {
        try (Connection c = ds.getConnection()) {
            return insertSession(c, cfg.clock().instant(), userId, kind, venueId, admin, ttl).token();
        }
    }

    /** A new session's bearer token (shown once) and its row id. */
    record Issued(String token, UUID sessionId) {}

    static Issued insertSession(
            Connection c, Instant now, UUID userId, String kind, UUID venueId, boolean admin, Duration ttl)
            throws SQLException {
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        UUID id = UUID.randomUUID();
        exec(c, "insert into session (id, token_hash, user_id, kind, venue_id, admin, created_at, expires_at)"
                + " values (?, ?, ?, ?, ?, ?, ?, ?)",
                id, sha256(token), userId, kind, venueId, admin, ts(now), ts(now.plus(ttl)));
        return new Issued(token, id);
    }

    /**
     * Revokes the sessions that give a user access to one venue, inside the caller's transaction: their staff
     * sessions for the venue, and, when no active membership is left anywhere, every session they have.
     * User sessions (owner and manager logins) read their memberships on every request, so a disabled
     * membership cuts them off for that venue without revoking anything.
     */
    static int revokeMemberSessions(Connection c, Instant now, UUID userId, UUID venueId) throws SQLException {
        int n = exec(c, "update session set revoked_at = ? where user_id = ? and kind = 'staff' and venue_id = ?"
                + " and revoked_at is null", ts(now), userId, venueId);
        n += exec(c, "update session set revoked_at = ? where user_id = ? and revoked_at is null"
                + " and not exists (select 1 from membership where user_id = ? and disabled_at is null)",
                ts(now), userId, userId);
        return n;
    }

    /** The principal of a bearer token, if the session exists, is not revoked or expired, and its user is not disabled. */
    public Optional<Principal> authenticate(String token) throws SQLException {
        if (token == null || !TOKEN_FORMAT.matcher(token).matches()) return Optional.empty();
        String sql = "select s.id, s.kind, s.user_id, s.venue_id, s.admin, s.expires_at,"
                + " u.display_name, u.email, u.is_admin from session s left join app_user u on u.id = s.user_id"
                + " where s.token_hash = ? and s.revoked_at is null and s.expires_at > ?"
                + " and (s.user_id is null or not u.disabled)";
        try (Connection c = ds.getConnection()) {
            UUID sessionId;
            String kind;
            UUID userId;
            UUID venueId;
            boolean admin;
            Instant expires;
            String name;
            String email;
            boolean userAdmin;
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                ps.setBytes(1, sha256(token));
                ps.setObject(2, ts(cfg.clock().instant()));
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) return Optional.empty();
                    sessionId = rs.getObject("id", UUID.class);
                    kind = rs.getString("kind");
                    userId = rs.getObject("user_id", UUID.class);
                    venueId = rs.getObject("venue_id", UUID.class);
                    userAdmin = rs.getBoolean("is_admin");
                    // an admin session stops being admin the moment the user is demoted
                    admin = rs.getBoolean("admin") && userAdmin;
                    expires = rs.getObject("expires_at", OffsetDateTime.class).toInstant();
                    name = rs.getString("display_name");
                    email = rs.getString("email");
                }
            }
            List<MembershipView> memberships = new ArrayList<>();
            List<SectionView> sections = new ArrayList<>();
            if (userId != null) {
                String msql = "select m.venue_id, v.name, m.role from membership m join venue v on v.id = m.venue_id"
                        + " where m.user_id = ? and m.disabled_at is null and (?::uuid is null or m.venue_id = ?)"
                        + " order by v.name, m.venue_id";
                try (PreparedStatement ps = c.prepareStatement(msql)) {
                    // a staff session only holds the venue whose code was typed
                    UUID only = kind.equals("staff") ? venueId : null;
                    ps.setObject(1, userId);
                    ps.setObject(2, only);
                    ps.setObject(3, only);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            memberships.add(new MembershipView(
                                    rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3)));
                        }
                    }
                }
            }
            if (userId != null) {
                // a staff session only holds the venue whose code was typed
                UUID only = kind.equals("staff") ? venueId : null;
                String ssql = "select s.id, s.venue_id, s.name,"
                        + " coalesce(array_agg(d.id order by d.sort_order, d.label) filter (where d.id is not null), '{}')"
                        + " from section s join membership m on m.user_id = s.user_id and m.venue_id = s.venue_id"
                        + " and m.disabled_at is null left join section_table st on st.section_id = s.id"
                        + " left join dining_table d on d.id = st.table_id and d.active"
                        + " where s.user_id = ? and (?::uuid is null or s.venue_id = ?)"
                        + " group by s.id order by s.sort_order, s.name";
                try (PreparedStatement ps = c.prepareStatement(ssql)) {
                    ps.setObject(1, userId);
                    ps.setObject(2, only);
                    ps.setObject(3, only);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            sections.add(new SectionView(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class),
                                    rs.getString(3), List.of((UUID[]) rs.getArray(4).getArray())));
                        }
                    }
                }
            }
            StationView station = null;
            if (kind.equals("station")) {
                touchStation(c, sessionId);
                station = stationView(c, sessionId, venueId);
            }
            return Optional.of(new Principal(sessionId, kind, userId, venueId, admin, name, email, userAdmin, expires,
                    List.copyOf(memberships), List.copyOf(sections), station));
        }
    }

    /** The station of this session and its venue's name; id and name are null if the session has no station row. */
    private static StationView stationView(Connection c, UUID sessionId, UUID venueId) throws SQLException {
        String sql = "select st.id, st.name, v.name from venue v left join station st on st.session_id = ? where v.id = ?";
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setObject(1, sessionId);
            ps.setObject(2, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return new StationView(rs.getObject(1, UUID.class), rs.getString(2), venueId, rs.getString(3));
            }
        }
    }

    /** Stations are not written on every request: at most once per this interval. */
    static final Duration STATION_TOUCH_INTERVAL = Duration.ofSeconds(10);

    /** Marks the station of this session as seen now (throttled). Also called while its WebSocket stays open. */
    void touchStation(Connection c, UUID sessionId) throws SQLException {
        Instant now = cfg.clock().instant();
        exec(c, "update station set last_seen_at = ? where session_id = ? and revoked_at is null and last_seen_at < ?",
                ts(now), sessionId, ts(now.minus(STATION_TOUCH_INTERVAL)));
    }

    public void touchStation(UUID sessionId) throws SQLException {
        try (Connection c = ds.getConnection()) {
            touchStation(c, sessionId);
        }
    }

    /**
     * Is this session still allowed to receive the venue's events? Read fresh from the database: a socket that was
     * authenticated just before a revocation or a disable committed is closed when this says no.
     */
    public boolean canSubscribe(UUID sessionId, UUID venueId) throws SQLException {
        String sql = "select 1 from session s left join app_user u on u.id = s.user_id"
                + " where s.id = ? and s.revoked_at is null and s.expires_at > ? and (s.user_id is null or not u.disabled)"
                + " and ((s.kind = 'station' and s.venue_id = ?) or (s.kind <> 'station'"
                + " and (s.kind <> 'staff' or s.venue_id = ?) and exists (select 1 from membership m"
                + " where m.user_id = s.user_id and m.venue_id = ? and m.disabled_at is null)))";
        try (Connection c = ds.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setObject(1, sessionId);
            ps.setObject(2, ts(cfg.clock().instant()));
            ps.setObject(3, venueId);
            ps.setObject(4, venueId);
            ps.setObject(5, venueId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    public void logout(Principal p) throws SQLException {
        try (Connection c = ds.getConnection()) {
            c.setAutoCommit(false);
            try {
                Instant now = cfg.clock().instant();
                exec(c, "update session set revoked_at = ? where id = ? and revoked_at is null", ts(now), p.sessionId());
                PushTokens.removeForSession(c, p.sessionId());
                audit(c, now, p.userId(), "logout", p.venueId(), Map.of("kind", p.kind()));
                c.commit();
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        }
    }

    // ---- audit ----------------------------------------------------------------------------------

    /** Appends to audit_log inside the caller's transaction. {@code actor} and {@code venue} may be null. */
    static void audit(Connection c, Instant at, UUID actor, String action, UUID venue, Map<String, ?> details)
            throws SQLException {
        String json;
        try {
            json = Json.MAPPER.writeValueAsString(details);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
        exec(c, "insert into audit_log (at, actor_user_id, action, venue_id, details) values (?, ?, ?, ?, ?::jsonb)",
                ts(at), actor, action, venue, json);
    }

    // ---- helpers --------------------------------------------------------------------------------

    private record UserRow(
            UUID id, String passwordHash, String totpSecret, Long totpLastStep, boolean isAdmin, boolean disabled) {}

    private static UserRow findUser(Connection c, String email) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("select id, password_hash, totp_secret, totp_last_step,"
                + " is_admin, disabled from app_user where lower(email) = ?")) {
            ps.setString(1, email);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return new UserRow(
                        rs.getObject("id", UUID.class),
                        rs.getString("password_hash"),
                        rs.getString("totp_secret"),
                        rs.getObject("totp_last_step", Long.class),
                        rs.getBoolean("is_admin"),
                        rs.getBoolean("disabled"));
            }
        }
    }

    static String normaliseEmail(String email) {
        return email.trim().toLowerCase(java.util.Locale.ROOT);
    }

    static byte[] uuidBytes(UUID id) {
        return ByteBuffer.allocate(16).putLong(id.getMostSignificantBits()).putLong(id.getLeastSignificantBits()).array();
    }

    static byte[] sha256(String s) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static OffsetDateTime ts(Instant i) {
        return OffsetDateTime.ofInstant(i, ZoneOffset.UTC);
    }

    static int exec(Connection c, String sql, Object... params) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) ps.setObject(i + 1, params[i]);
            // `select pg_advisory_xact_lock(...)` returns a row; executeUpdate rejects it, so use execute
            ps.execute();
            return Math.max(ps.getUpdateCount(), 0);
        }
    }
}
