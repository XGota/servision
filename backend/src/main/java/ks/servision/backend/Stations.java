package ks.servision.backend;

import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.spec.X509EncodedKeySpec;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import ks.servision.backend.ManageViews.PairedStation;
import ks.servision.backend.ManageViews.PairingCode;
import ks.servision.backend.ManageViews.Station;

/**
 * Station pairing. The owner creates a one-time code (8 characters from an alphabet without look-alikes, 15 minutes,
 * stored only as SHA-256); the station trades it, with its public key (SPKI PEM) and a name, for a long-lived
 * session token of kind {@code station}. The station row remembers the key's fingerprint and when it was last seen.
 */
public final class Stations {
    static final int CODE_LENGTH = 8;
    static final Duration CODE_TTL = Duration.ofMinutes(15);
    static final Duration SESSION_TTL = Duration.ofDays(365);
    private static final Pattern CODE_FORMAT = Pattern.compile("[2-9A-HJKMNP-Z]{8}");
    private static final int MAX_OPEN_CODES = 20;
    private static final int MAX_NAME = 60;
    private static final int MAX_PEM = 4096;
    private static final String[] KEY_ALGORITHMS = {"EC", "RSA", "Ed25519"};

    private final DataSource ds;
    private final Clock clock;

    public Stations(DataSource ds, Clock clock) {
        this.ds = ds;
        this.clock = clock;
    }

    public Reply createCode(UUID venue, UUID actor) throws SQLException {
        for (int attempt = 0; attempt < 10; attempt++) {
            String code = VenueAdmin.randomCode(CODE_LENGTH);
            try {
                Reply done = Sql.tx(ds, c -> {
                    Instant now = clock.instant();
                    Sql.exec(c, "delete from station_pairing where expires_at < ?", now.minus(Duration.ofDays(1)));
                    if (Sql.first(c, "select count(*) from station_pairing where venue_id = ? and used_at is null"
                            + " and expires_at > ?", rs -> rs.getLong(1), venue, now) >= MAX_OPEN_CODES) {
                        return Reply.conflict("too_many_codes");
                    }
                    Instant expires = now.plus(CODE_TTL);
                    Sql.exec(c, "insert into station_pairing (venue_id, code_hash, created_by, created_at, expires_at)"
                            + " values (?, ?, ?, ?, ?)", venue, hash(code), actor, now, expires);
                    Auth.audit(c, now, actor, "station.pairing_code", venue, Map.of("expiresAt", expires));
                    return Reply.created(new PairingCode(code, expires));
                });
                return done;
            } catch (SQLException e) {
                if (!"23505".equals(e.getSQLState())) throw e; // the code hash collided: draw another
            }
        }
        throw new SQLException("no free pairing code after 10 attempts");
    }

    /**
     * Trades a code for a station token. Name and key are checked before the code is spent, so a typo does not
     * burn it. Unknown, expired and already used codes all answer {@code 404 invalid_code}.
     */
    public Reply pair(String rawCode, String pem, String rawName) throws SQLException {
        String code = rawCode == null ? "" : rawCode.replaceAll("[\\s-]", "").toUpperCase(java.util.Locale.ROOT);
        String name = rawName == null ? "" : rawName.trim();
        if (name.isEmpty() || name.length() > MAX_NAME) return Reply.invalid("invalid_name");
        String fingerprint = fingerprint(pem);
        if (fingerprint == null) return Reply.invalid("invalid_public_key");
        if (!CODE_FORMAT.matcher(code).matches()) return Reply.notFound("invalid_code");
        return Sql.tx(ds, c -> {
            Instant now = clock.instant();
            // single use: whoever flips used_at first wins
            UUID venue = Sql.first(c, "update station_pairing set used_at = ? where code_hash = ? and used_at is null"
                    + " and expires_at > ? returning venue_id", rs -> rs.getObject(1, UUID.class), now, hash(code), now);
            if (venue == null) return Reply.notFound("invalid_code");
            Auth.Issued session = Auth.insertSession(c, now, null, "station", venue, false, SESSION_TTL);
            UUID id = UUID.randomUUID();
            Sql.exec(c, "insert into station (id, venue_id, name, public_key_pem, public_key_fingerprint, session_id,"
                    + " paired_at, last_seen_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
                    id, venue, name, pem.trim(), fingerprint, session.sessionId(), now, now);
            Auth.audit(c, now, null, "station.paired", venue,
                    Map.of("stationId", id, "name", name, "fingerprint", fingerprint));
            return Reply.created(new PairedStation(session.token(), id, venue, name, fingerprint));
        });
    }

    public List<Station> list(UUID venue) throws SQLException {
        Instant now = clock.instant();
        try (Connection c = ds.getConnection()) {
            return Sql.query(c, "select id, name, public_key_fingerprint, paired_at, last_seen_at, revoked_at from station"
                    + " where venue_id = ? order by paired_at, id", rs -> {
                        Instant seen = Sql.instant(rs, "last_seen_at");
                        Instant revoked = Sql.instant(rs, "revoked_at");
                        String status = revoked != null ? "revoked"
                                : seen.isBefore(now.minus(Duration.ofMinutes(VenueAdmin.STATION_STALE_MINUTES)))
                                        ? "stale" : "online";
                        return new Station(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3),
                                Sql.instant(rs, "paired_at"), seen, revoked, status);
                    }, venue);
        }
    }

    /** What a revocation did: the reply, and the revoked session whose sockets the caller must close. */
    public record Revocation(Reply reply, UUID sessionId) {}

    public Revocation revoke(UUID venue, UUID stationId, UUID actor) throws SQLException {
        return Sql.tx(ds, c -> {
            Instant now = clock.instant();
            UUID session = Sql.first(c, "select session_id from station where id = ? and venue_id = ? for update",
                    rs -> rs.getObject(1, UUID.class), stationId, venue);
            if (session == null) return new Revocation(Reply.notFound("station_not_found"), null);
            Sql.exec(c, "update station set revoked_at = ? where id = ? and revoked_at is null", now, stationId);
            Sql.exec(c, "update session set revoked_at = ? where id = ? and revoked_at is null", now, session);
            Auth.audit(c, now, actor, "station.revoke", venue, Map.of("stationId", stationId));
            Station view = find(c, venue, stationId);
            return new Revocation(Reply.ok(view), session);
        });
    }

    private static Station find(Connection c, UUID venue, UUID id) throws SQLException {
        return Sql.first(c, "select id, name, public_key_fingerprint, paired_at, last_seen_at, revoked_at from station"
                + " where id = ? and venue_id = ?", rs -> new Station(rs.getObject(1, UUID.class), rs.getString(2),
                        rs.getString(3), Sql.instant(rs, "paired_at"), Sql.instant(rs, "last_seen_at"),
                        Sql.instant(rs, "revoked_at"), "revoked"), id, venue);
    }

    /** Lower-case hex SHA-256 of the DER bytes of a valid SPKI public key (EC, RSA or Ed25519), else null. */
    static String fingerprint(String pem) {
        if (pem == null || pem.length() > MAX_PEM) return null;
        String body = pem.trim();
        String begin = "-----BEGIN PUBLIC KEY-----";
        String end = "-----END PUBLIC KEY-----";
        if (!body.startsWith(begin) || !body.endsWith(end)) return null;
        byte[] der;
        try {
            der = Base64.getMimeDecoder().decode(body.substring(begin.length(), body.length() - end.length()));
        } catch (IllegalArgumentException e) {
            return null;
        }
        for (String algorithm : KEY_ALGORITHMS) {
            try {
                KeyFactory.getInstance(algorithm).generatePublic(new X509EncodedKeySpec(der));
                return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(der));
            } catch (java.security.GeneralSecurityException e) {
                // not this algorithm
            }
        }
        return null;
    }

    private static byte[] hash(String code) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(code.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
