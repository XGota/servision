package ks.servision.backend;

import java.time.Clock;
import java.time.Duration;
import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/** Server tunables that are not connection details. Tests inject short timers and a fake clock. */
public record Settings(
        Escalation escalation, Clock rateLimitClock, Duration wsPing, Set<String> corsOrigins, AuthSettings auth,
        LoginLimiter.LoginLimits loginLimits, TrustedProxies trustedProxies, ExpoPushSender push) {
    public static final Duration DEFAULT_WS_PING = Duration.ofSeconds(20);

    /** {@code seed} is SERVISION_SEED: it lets the server start without SERVISION_SECRET_KEY (dev key). */
    public static Settings fromEnv(Map<String, String> env, boolean seed) {
        return new Settings(Escalation.fromEnv(env), Clock.systemUTC(), DEFAULT_WS_PING,
                parseOrigins(env.get("SERVISION_CORS_ORIGINS")), AuthSettings.fromEnv(env, seed),
                LoginLimiter.LoginLimits.DEFAULT, TrustedProxies.parse(env.get("SERVISION_TRUSTED_PROXIES")),
                HttpExpoPushSender.fromEnv(env));
    }

    /** Comma-separated exact origins; blanks and trailing slashes are dropped. Null or empty: no CORS. */
    static Set<String> parseOrigins(String raw) {
        if (raw == null) return Set.of();
        return Arrays.stream(raw.split(","))
                .map(String::trim)
                .map(o -> o.replaceAll("/+$", ""))
                .filter(o -> !o.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
    }

    public static Settings withoutEscalation() {
        return new Settings(Escalation.disabled(), Clock.systemUTC(), DEFAULT_WS_PING, Set.of(), AuthSettings.forTests(),
                LoginLimiter.LoginLimits.RELAXED, TrustedProxies.NONE, ExpoPushSender.DISABLED);
    }

    public Settings withEscalation(Escalation e) {
        return new Settings(e, rateLimitClock, wsPing, corsOrigins, auth, loginLimits, trustedProxies, push);
    }

    public Settings withRateLimitClock(Clock c) {
        return new Settings(escalation, c, wsPing, corsOrigins, auth, loginLimits, trustedProxies, push);
    }

    public Settings withWsPing(Duration d) {
        return new Settings(escalation, rateLimitClock, d, corsOrigins, auth, loginLimits, trustedProxies, push);
    }

    public Settings withCorsOrigins(Set<String> origins) {
        return new Settings(escalation, rateLimitClock, wsPing, origins, auth, loginLimits, trustedProxies, push);
    }

    public Settings withAuth(AuthSettings a) {
        return new Settings(escalation, rateLimitClock, wsPing, corsOrigins, a, loginLimits, trustedProxies, push);
    }

    public Settings withLoginLimits(LoginLimiter.LoginLimits l) {
        return new Settings(escalation, rateLimitClock, wsPing, corsOrigins, auth, l, trustedProxies, push);
    }

    /** Trusts {@code X-Forwarded-For} from these proxies only (see {@link TrustedProxies}). */
    public Settings withTrustedProxies(String cidrs) {
        return new Settings(escalation, rateLimitClock, wsPing, corsOrigins, auth, loginLimits, TrustedProxies.parse(cidrs), push);
    }

    /** The sender for push notifications (tests pass a recording one). */
    public Settings withPush(ExpoPushSender sender) {
        return new Settings(escalation, rateLimitClock, wsPing, corsOrigins, auth, loginLimits, trustedProxies, sender);
    }
}
