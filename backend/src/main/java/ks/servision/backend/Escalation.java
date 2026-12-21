package ks.servision.backend;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;

/**
 * Escalation thresholds per task priority. A task created at T escalates to level n at
 * T + n * threshold, up to {@link #MAX_LEVEL}, so due times can be re-derived from the stored
 * created_at and escalation_level at any time.
 */
public record Escalation(boolean enabled, Duration high, Duration medium, Duration low) {
    public static final int MAX_LEVEL = 3;

    public static Escalation of(Duration high, Duration medium, Duration low) {
        return new Escalation(true, high, medium, low);
    }

    public static Escalation disabled() {
        return new Escalation(false, Duration.ofMinutes(1), Duration.ofMinutes(2), Duration.ofMinutes(5));
    }

    /** Defaults 60 s / 120 s / 300 s; override with SERVISION_ESCALATION_MS_HIGH, _MEDIUM, _LOW. */
    public static Escalation fromEnv(Map<String, String> env) {
        return of(
                millis(env, "SERVISION_ESCALATION_MS_HIGH", 60_000),
                millis(env, "SERVISION_ESCALATION_MS_MEDIUM", 120_000),
                millis(env, "SERVISION_ESCALATION_MS_LOW", 300_000));
    }

    private static Duration millis(Map<String, String> env, String name, long fallback) {
        long ms = Long.parseLong(env.getOrDefault(name, Long.toString(fallback)).trim());
        if (ms <= 0) throw new IllegalArgumentException(name + " must be positive");
        return Duration.ofMillis(ms);
    }

    /** These thresholds with a venue's overrides applied (null keeps the default). Enabled stays as configured. */
    public Escalation withOverrides(Integer highMs, Integer mediumMs, Integer lowMs) {
        return new Escalation(
                enabled,
                highMs == null ? high : Duration.ofMillis(highMs),
                mediumMs == null ? medium : Duration.ofMillis(mediumMs),
                lowMs == null ? low : Duration.ofMillis(lowMs));
    }

    public Duration threshold(String priority) {
        return switch (priority) {
            case "high" -> high;
            case "medium" -> medium;
            default -> low;
        };
    }

    /** When the next escalation step of a task is due, given its stored state. */
    public Instant nextDue(Instant createdAt, String priority, int level) {
        return createdAt.plus(threshold(priority).multipliedBy(level + 1L));
    }
}
