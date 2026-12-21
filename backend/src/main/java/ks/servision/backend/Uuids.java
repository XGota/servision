package ks.servision.backend;

import java.security.SecureRandom;
import java.util.UUID;

/**
 * UUIDv7 (RFC 9562): a 48-bit Unix millisecond timestamp, so ids sort by creation time, then a counter and random
 * bits. Within one millisecond the 12-bit counter (RFC 9562 method 1) keeps ids of one process strictly increasing,
 * which matters for {@code table_event}: its ids are an append-only log's order.
 */
final class Uuids {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Object LOCK = new Object();
    private static long lastMillis = -1;
    private static int counter;

    private Uuids() {}

    static UUID v7() {
        return v7(System.currentTimeMillis());
    }

    static UUID v7(long nowMillis) {
        long millis;
        int seq;
        synchronized (LOCK) {
            if (nowMillis > lastMillis) {
                lastMillis = nowMillis;
                // start low, so a burst within the same millisecond has room to count up
                counter = RANDOM.nextInt(0x200);
            } else if (++counter > 0xFFF) {
                // counter exhausted (or the clock went backwards): borrow the next millisecond
                lastMillis++;
                counter = 0;
            }
            millis = lastMillis;
            seq = counter;
        }
        long high = (millis << 16) | 0x7000L | seq;
        long low = (RANDOM.nextLong() & 0x3FFFFFFFFFFFFFFFL) | 0x8000000000000000L;
        return new UUID(high, low);
    }

    /** The Unix millisecond timestamp inside a UUIDv7. */
    static long millisOf(UUID id) {
        return id.getMostSignificantBits() >>> 16;
    }
}
