package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.UUID;
import org.junit.jupiter.api.Test;

class UuidsTest {
    @Test
    void hasVersion7VariantAndTheTimestamp() {
        long before = System.currentTimeMillis();
        UUID id = Uuids.v7();
        long after = System.currentTimeMillis();
        assertEquals(7, id.version());
        assertEquals(2, id.variant());
        assertTrue(Uuids.millisOf(id) >= before && Uuids.millisOf(id) <= after + 1, "timestamp " + Uuids.millisOf(id));
        assertEquals('7', id.toString().charAt(14));
    }

    @Test
    void idsFromOneProcessIncreaseStrictlyEvenWithinAMillisecond() {
        UUID previous = Uuids.v7(1_800_000_000_000L);
        for (int i = 0; i < 20_000; i++) {
            // the same millisecond, then a clock that steps back: ids must still rise
            UUID next = Uuids.v7(i < 10_000 ? 1_800_000_000_000L : 1_799_999_999_000L);
            assertTrue(compare(previous, next) < 0, "not increasing at " + i);
            previous = next;
        }
    }

    /** Postgres and the textual form order UUIDs byte by byte, most significant first (unsigned). */
    private static int compare(UUID a, UUID b) {
        int c = Long.compareUnsigned(a.getMostSignificantBits(), b.getMostSignificantBits());
        return c != 0 ? c : Long.compareUnsigned(a.getLeastSignificantBits(), b.getLeastSignificantBits());
    }
}
