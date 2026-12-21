package ks.servision.backend;

import java.time.Clock;
import java.time.Duration;
import java.util.Map;

/** Identity tunables. Tests inject a hand-moved clock and short lifetimes. */
public record AuthSettings(
        Clock clock, Duration sessionTtl, Duration adminSessionTtl, Duration wsAuthTimeout, SecretBox secrets,
        Duration stationHeartbeat) {
    /** Failures from one client address that lock a subject for that address. */
    public static final int MAX_FAILURES = 5;
    /** Failures from all addresses together that lock a subject for everyone. */
    public static final int MAX_SUBJECT_FAILURES = 50;
    public static final Duration FAILURE_WINDOW = Duration.ofMinutes(15);
    public static final Duration LOCKOUT = Duration.ofMinutes(5);
    /** While a station's WebSocket is open its last-seen time is refreshed this often. */
    public static final Duration STATION_HEARTBEAT = Duration.ofSeconds(60);

    /**
     * Reads SERVISION_SECRET_KEY (Base64, 32 bytes), SERVISION_SESSION_DAYS (default 30) and
     * SERVISION_ADMIN_SESSION_HOURS (default 12). Without a key the server refuses to start unless the
     * dev seed is on, which falls back to a fixed, public dev key.
     */
    public static AuthSettings fromEnv(Map<String, String> env, boolean seed) {
        String key = env.get("SERVISION_SECRET_KEY");
        SecretBox box;
        if (key == null || key.isBlank()) {
            if (!seed) {
                throw new IllegalStateException("SERVISION_SECRET_KEY is required (Base64 of 32 random bytes,"
                        + " e.g. `openssl rand -base64 32`); it encrypts TOTP secrets at rest");
            }
            System.err.println("WARNING: SERVISION_SECRET_KEY is not set; using the fixed dev key (SERVISION_SEED=true)."
                    + " Never do this with real data.");
            box = SecretBox.dev();
        } else {
            box = SecretBox.fromBase64(key);
        }
        return new AuthSettings(
                Clock.systemUTC(),
                Duration.ofDays(Long.parseLong(env.getOrDefault("SERVISION_SESSION_DAYS", "30"))),
                Duration.ofHours(Long.parseLong(env.getOrDefault("SERVISION_ADMIN_SESSION_HOURS", "12"))),
                Duration.ofSeconds(5),
                box,
                STATION_HEARTBEAT);
    }

    /** Dev key, system clock, default lifetimes: for tests and tools. */
    public static AuthSettings forTests() {
        return new AuthSettings(
                Clock.systemUTC(), Duration.ofDays(30), Duration.ofHours(12), Duration.ofSeconds(5), SecretBox.dev(),
                STATION_HEARTBEAT);
    }

    public AuthSettings withClock(Clock c) {
        return new AuthSettings(c, sessionTtl, adminSessionTtl, wsAuthTimeout, secrets, stationHeartbeat);
    }

    public AuthSettings withWsAuthTimeout(Duration d) {
        return new AuthSettings(clock, sessionTtl, adminSessionTtl, d, secrets, stationHeartbeat);
    }

    public AuthSettings withStationHeartbeat(Duration d) {
        return new AuthSettings(clock, sessionTtl, adminSessionTtl, wsAuthTimeout, secrets, d);
    }
}
