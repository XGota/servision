package ks.servision.backend;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;

/** In-memory sliding-window limit per key. Only tokens of existing tables reach it, so it stays small. */
public final class RateLimiter {
    private final int max;
    private final Duration window;
    private final Clock clock;
    private final Map<String, ArrayDeque<Instant>> hits = new HashMap<>();

    public RateLimiter(int max, Duration window, Clock clock) {
        this.max = max;
        this.window = window;
        this.clock = clock;
    }

    /** Records an action. Returns 0 if allowed, otherwise the seconds until the key may act again. */
    public synchronized long tryAcquire(String key) {
        Instant now = clock.instant();
        Instant cutoff = now.minus(window);
        if (hits.size() > 10_000) hits.values().removeIf(q -> q.isEmpty() || q.peekLast().isBefore(cutoff));
        ArrayDeque<Instant> q = hits.computeIfAbsent(key, k -> new ArrayDeque<>());
        while (!q.isEmpty() && !q.peekFirst().isAfter(cutoff)) q.pollFirst();
        if (q.size() >= max) {
            long wait = Duration.between(now, q.peekFirst().plus(window)).toSeconds() + 1;
            return Math.max(1, wait);
        }
        q.addLast(now);
        return 0;
    }
}
