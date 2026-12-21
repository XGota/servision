package ks.servision.backend;

import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * A gate in front of every login, checked before any lookup or hashing and identically for real and made-up
 * subjects (so it cannot be used to tell them apart): two token buckets, both refused with the same
 * {@code 429 rate_limited} and a Retry-After. Every attempt takes a token from its address's bucket; the global one
 * is only looked at up front and charged (even into debt) by {@link #recordFailure()} for failed logins, so successful logins cannot
 * be used to drain it.
 * <ul>
 *   <li>per client address ({@link LoginLimits#addressBurst()}, refilling {@link LoginLimits#addressPerMinute()} a
 *       minute): one client cannot ask for more than this, whoever it is trying to sign in as;</li>
 *   <li>global ({@link LoginLimits#globalBurst()}, then {@link LoginLimits#globalPerSecond()} a second): bounds the
 *       hashing of wrong guesses. The per-address refill is far below the global one, so it takes many addresses
 *       to drain it; refused attempts never reach it.</li>
 * </ul>
 * IPv6 addresses share a bucket per /64. The per-address table is bounded (least recently used addresses are forgotten at {@link #MAX_ADDRESSES}).
 */
final class LoginLimiter {
    static final int MAX_ADDRESSES = 10_000;

    /** Defaults: 10 attempts at once then 10 a minute per address; 30 at once then 10 a second overall. */
    record LoginLimits(double addressBurst, double addressPerMinute, double globalBurst, double globalPerSecond) {
        static final LoginLimits DEFAULT = new LoginLimits(10, 10, 30, 10);
        /** Effectively unlimited per address, for tests that sign in many times from one address. */
        static final LoginLimits RELAXED = new LoginLimits(10_000, 600_000, 30, 10);
    }

    enum Verdict { ALLOW, ADDRESS_LIMITED, GLOBAL_LIMITED }

    record Decision(Verdict verdict, long retryAfterSeconds) {
        static final Decision ALLOW = new Decision(Verdict.ALLOW, 0);
    }

    private static final class Bucket {
        double tokens;
        Instant at;
        final double burst;
        final double perSecond;

        Bucket(double burst, double perSecond, Instant now) {
            this.burst = burst;
            this.perSecond = perSecond;
            this.tokens = burst;
            this.at = now;
        }

        void refill(Instant now) {
            double elapsed = Math.max(0, (now.toEpochMilli() - at.toEpochMilli()) / 1000.0);
            tokens = Math.min(burst, tokens + elapsed * perSecond);
            at = now;
        }

        /** Takes a token; 0 if taken, else the seconds until one is there. */
        long take(Instant now) {
            refill(now);
            if (tokens >= 1) {
                tokens -= 1;
                return 0;
            }
            return untilToken();
        }

        /** Takes a token whatever is left; the debt is floored at minus the burst. */
        void charge(Instant now) {
            refill(now);
            tokens = Math.max(-burst, tokens - 1);
        }

        /** 0 if a token is there, else the seconds until one is; takes nothing. */
        long peek(Instant now) {
            refill(now);
            return tokens >= 1 ? 0 : untilToken();
        }

        private long untilToken() {
            return Math.max(1, (long) Math.ceil((1 - tokens) / perSecond));
        }
    }

    private final Clock clock;
    private final LoginLimits limits;
    private final Bucket global;
    private final Map<String, Bucket> byAddress = new LinkedHashMap<>(256, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Bucket> eldest) {
            return size() > MAX_ADDRESSES;
        }
    };

    LoginLimiter(Clock clock, LoginLimits limits) {
        this.clock = clock;
        this.limits = limits;
        this.global = new Bucket(limits.globalBurst(), limits.globalPerSecond(), clock.instant());
    }

    /**
     * The bucket (and lockout) key of a client address: IPv4 and anything that is not an IP literal as is, IPv6 by
     * its /64, since one subscriber holds a whole /64 and could otherwise mint unlimited addresses.
     */
    static String addressKey(String address) {
        if (address == null || address.indexOf(':') < 0) return address;
        try {
            // a literal: no name lookup happens
            byte[] b = java.net.InetAddress.getByName(address).getAddress();
            if (b.length != 16) return java.net.InetAddress.getByAddress(b).getHostAddress(); // IPv4-mapped
            return String.format("%02x%02x:%02x%02x:%02x%02x:%02x%02x::/64", b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]);
        } catch (java.net.UnknownHostException | RuntimeException e) {
            return address;
        }
    }

    synchronized Decision check(String address) {
        Instant now = clock.instant();
        Bucket mine = byAddress.computeIfAbsent(
                addressKey(address), k -> new Bucket(limits.addressBurst(), limits.addressPerMinute() / 60.0, now));
        long wait = mine.take(now);
        if (wait > 0) return new Decision(Verdict.ADDRESS_LIMITED, wait);
        wait = global.peek(now);
        return wait > 0 ? new Decision(Verdict.GLOBAL_LIMITED, wait) : Decision.ALLOW;
    }

    /**
     * A login that failed (and so was hashed for nothing) always costs the global bucket a token. The balance may go
     * negative (down to about minus the burst), so failures that finish while it is empty are paid for by a longer wait.
     */
    synchronized void recordFailure() {
        global.charge(clock.instant());
    }

    synchronized int trackedAddresses() {
        return byAddress.size();
    }
}
