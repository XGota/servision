package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class TotpTest {
    static final byte[] SECRET = "12345678901234567890".getBytes(StandardCharsets.US_ASCII);

    @Test
    void rfc6238Sha1Vectors() {
        // RFC 6238 appendix B (SHA-1, 8 digits), here also truncated to the last 6 digits
        long[][] cases = {
            {59L, 94287082L}, {1111111109L, 7081804L}, {1111111111L, 14050471L},
            {1234567890L, 89005924L}, {2000000000L, 69279037L}, {20000000000L, 65353130L}
        };
        for (long[] c : cases) {
            long step = Totp.step(Instant.ofEpochSecond(c[0]));
            assertEquals(String.format("%08d", c[1]), Totp.code(SECRET, step, 8), "8 digits at " + c[0]);
            assertEquals(String.format("%06d", c[1] % 1_000_000), Totp.code(SECRET, step), "6 digits at " + c[0]);
        }
    }

    @Test
    void devSecretIsTheRfcKey() {
        assertArrayEquals(SECRET, Totp.base32Decode(Totp.DEV_SECRET_BASE32));
    }

    @Test
    void acceptsOneStepEitherSideButNotTwo() {
        Instant now = Instant.ofEpochSecond(1_700_000_000L);
        long step = Totp.step(now);
        for (long delta : new long[] {-1, 0, 1}) {
            assertEquals(step + delta, Totp.match(SECRET, Totp.code(SECRET, step + delta), now, null).getAsLong());
        }
        assertTrue(Totp.match(SECRET, Totp.code(SECRET, step - 2), now, null).isEmpty());
        assertTrue(Totp.match(SECRET, Totp.code(SECRET, step + 2), now, null).isEmpty());
    }

    @Test
    void aStepAtOrBeforeTheLastUsedOneIsAReplay() {
        Instant now = Instant.ofEpochSecond(1_700_000_000L);
        long step = Totp.step(now);
        String code = Totp.code(SECRET, step);
        assertTrue(Totp.match(SECRET, code, now, step).isEmpty());
        assertTrue(Totp.match(SECRET, code, now, step + 1).isEmpty());
        assertEquals(step, Totp.match(SECRET, code, now, step - 1).getAsLong());
    }

    @Test
    void rejectsWrongLengthAndNonDigits() {
        Instant now = Instant.ofEpochSecond(1_700_000_000L);
        assertTrue(Totp.match(SECRET, "12345", now, null).isEmpty());
        assertTrue(Totp.match(SECRET, "abcdef", now, null).isEmpty());
    }
}
