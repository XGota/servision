package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Duration;
import ks.servision.backend.Harness.TestClock;
import ks.servision.backend.LoginLimiter.LoginLimits;
import ks.servision.backend.LoginLimiter.Verdict;
import org.junit.jupiter.api.Test;

class LoginLimiterTest {
    TestClock clock = new TestClock();
    LoginLimiter limiter = new LoginLimiter(clock, LoginLimits.DEFAULT);

    @Test
    void oneAddressRunsOutAndRefillsSlowly() {
        for (int i = 0; i < 10; i++) assertEquals(Verdict.ALLOW, limiter.check("1.1.1.1").verdict(), "attempt " + i);
        LoginLimiter.Decision limited = limiter.check("1.1.1.1");
        assertEquals(Verdict.ADDRESS_LIMITED, limited.verdict());
        assertTrue(limited.retryAfterSeconds() >= 1 && limited.retryAfterSeconds() <= 6, "10 a minute: " + limited.retryAfterSeconds());
        clock.advance(Duration.ofSeconds(7));
        assertEquals(Verdict.ALLOW, limiter.check("1.1.1.1").verdict());
        assertEquals(Verdict.ADDRESS_LIMITED, limiter.check("1.1.1.1").verdict());
    }

    @Test
    void anotherAddressHasItsOwnBudget() {
        for (int i = 0; i < 100; i++) limiter.check("1.1.1.1");
        assertEquals(Verdict.ALLOW, limiter.check("2.2.2.2").verdict());
    }

    @Test
    void oneAddressCannotDrainTheGlobalBucket() {
        for (int i = 0; i < 100_000; i++) limiter.check("1.1.1.1");
        // refused attempts never reach the global bucket, and allowed ones do not charge it: only failures do
        for (int i = 0; i < 40; i++) assertEquals(Verdict.ALLOW, limiter.check("9.9.9." + i).verdict(), "address " + i);
    }

    @Test
    void successfulLoginsNeverChargeTheGlobalBucket() {
        // 1000 addresses, each logging in successfully (check, no recordFailure): nobody is ever locked out
        for (int i = 0; i < 1000; i++) assertEquals(Verdict.ALLOW, limiter.check("10.1." + (i / 250) + "." + (i % 250)).verdict(), "login " + i);
    }

    @Test
    void theGlobalBucketBoundsTheHashingOfWrongGuessesWhoeverAsks() {
        for (int i = 0; i < 30; i++) {
            assertEquals(Verdict.ALLOW, limiter.check("10.0.0." + i).verdict(), "attempt " + i);
            limiter.recordFailure();
        }
        LoginLimiter.Decision limited = limiter.check("10.0.1.1");
        assertEquals(Verdict.GLOBAL_LIMITED, limited.verdict());
        assertEquals(1, limited.retryAfterSeconds());
        clock.advance(Duration.ofMillis(500)); // 10 a second: five tokens
        for (int i = 0; i < 5; i++) {
            assertEquals(Verdict.ALLOW, limiter.check("10.0.2." + i).verdict());
            limiter.recordFailure();
        }
        assertEquals(Verdict.GLOBAL_LIMITED, limiter.check("10.0.3.1").verdict());
    }

    @Test
    void failuresFinishingWhileTheGlobalBucketIsEmptyStillCostAndTheDebtCarriesForward() {
        for (int i = 0; i < 30; i++) limiter.recordFailure();
        for (int i = 0; i < 20; i++) limiter.recordFailure(); // all finish with the bucket empty: 20 tokens of debt
        clock.advance(Duration.ofSeconds(2)); // 20 tokens refilled pay the debt exactly
        assertEquals(Verdict.GLOBAL_LIMITED, limiter.check("10.0.0.1").verdict());
        clock.advance(Duration.ofMillis(200)); // two tokens above zero
        assertEquals(Verdict.ALLOW, limiter.check("10.0.0.2").verdict());
        // the debt is floored at about minus the burst, so a flood cannot lock logins out for longer than that
        for (int i = 0; i < 1000; i++) limiter.recordFailure();
        clock.advance(Duration.ofSeconds(3)); // 30 tokens of debt, 30 refilled
        assertEquals(Verdict.GLOBAL_LIMITED, limiter.check("10.0.0.3").verdict());
        clock.advance(Duration.ofMillis(200));
        assertEquals(Verdict.ALLOW, limiter.check("10.0.0.4").verdict());
    }

    @Test
    void theAddressTableIsBounded() {
        for (int i = 0; i < LoginLimiter.MAX_ADDRESSES + 500; i++) limiter.check("a" + i);
        assertEquals(LoginLimiter.MAX_ADDRESSES, limiter.trackedAddresses());
    }

    @Test
    void ipv6AddressesInOneSlash64ShareABucket() {
        for (int i = 0; i < 10; i++) {
            assertEquals(Verdict.ALLOW, limiter.check("2001:db8:1:2:0:0:0:" + i).verdict(), "attempt " + i);
        }
        assertEquals(Verdict.ADDRESS_LIMITED, limiter.check("2001:db8:1:2:aaaa:bbbb:cccc:dddd").verdict());
        assertEquals(Verdict.ALLOW, limiter.check("2001:db8:1:3::1").verdict(), "the next /64 has its own");
        assertEquals(2, limiter.trackedAddresses(), "two /64s tracked");
    }

    @Test
    void addressKeyFoldsIpv6ToTheFirstSixtyFourBitsAndLeavesTheRest() {
        assertEquals(LoginLimiter.addressKey("2001:db8:1:2::1"), LoginLimiter.addressKey("2001:DB8:1:2:ffff::9"));
        assertEquals("1.2.3.4", LoginLimiter.addressKey("1.2.3.4"));
        assertEquals("1.2.3.4", LoginLimiter.addressKey("::ffff:1.2.3.4"));
        assertEquals("unknown", LoginLimiter.addressKey("unknown"));
    }
}
