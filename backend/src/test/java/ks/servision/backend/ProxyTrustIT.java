package ks.servision.backend;

import static ks.servision.backend.Harness.DRITA_EMAIL;
import static ks.servision.backend.Harness.DRITA_PASSWORD;
import static ks.servision.backend.Harness.ownerBody;
import static ks.servision.backend.Harness.staffBody;
import static org.junit.jupiter.api.Assertions.assertEquals;

import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import ks.servision.backend.LoginLimiter.LoginLimits;
import org.junit.jupiter.api.Test;

/** SERVISION_TRUSTED_PROXIES: the login and pairing limiters charge the forwarded client, but only via a trusted peer. */
class ProxyTrustIT {
    static Settings settings(String trusted) {
        return Settings.withoutEscalation().withRateLimitClock(new TestClock()).withLoginLimits(LoginLimits.DEFAULT)
                .withTrustedProxies(trusted);
    }

    static final java.util.concurrent.atomic.AtomicInteger SUBJECT = new java.util.concurrent.atomic.AtomicInteger();

    /** A failed staff login; a new venue code each time, so the per-subject lockout never gets involved. */
    static int login(Harness h, String forwardedFor) throws Exception {
        return h.postWithHeaders("/api/auth/staff", staffBody("GHOST" + SUBJECT.incrementAndGet(), "0001"),
                "X-Forwarded-For", forwardedFor).status();
    }

    @Test
    void behindATrustedProxyEachForwardedClientHasItsOwnLoginBucket() throws Exception {
        try (Harness h = Harness.start(settings("127.0.0.0/8"))) {
            for (int i = 0; i < 10; i++) assertEquals(401, login(h, "198.51.100." + (i + 1) + ", 203.0.113.5"), "attempt " + i);
            // the left part is the client's claim and does not buy a new bucket
            assertEquals(429, login(h, "198.51.100.99, 203.0.113.5"));
            assertEquals(429, login(h, "203.0.113.5"));
            // another client behind the same proxy is served
            assertEquals(401, login(h, "198.51.100.7, 203.0.113.6"));
        }
    }

    @Test
    void withoutTrustedProxiesTheHeaderIsIgnoredSoItCannotDodgeTheLimit() throws Exception {
        try (Harness h = Harness.start(settings(""))) {
            for (int i = 0; i < 10; i++) assertEquals(401, login(h, "203.0.113." + i), "attempt " + i);
            assertEquals(429, login(h, "203.0.113.200"));
        }
    }

    @Test
    void aPeerOutsideTheListIsNotBelieved() throws Exception {
        try (Harness h = Harness.start(settings("10.0.0.0/8"))) { // the test client connects from 127.0.0.1
            for (int i = 0; i < 10; i++) assertEquals(401, login(h, "203.0.113." + i), "attempt " + i);
            assertEquals(429, login(h, "203.0.113.200"));
        }
    }

    @Test
    void fiveWrongPasswordsLockOnlyTheAddressTheyCameFrom() throws Exception {
        try (Harness h = Harness.start(settings("127.0.0.1"))) {
            for (int i = 0; i < 5; i++) {
                assertEquals(401, h.postWithHeaders("/api/auth/owner", ownerBody(DRITA_EMAIL, "wrong" + i),
                        "X-Forwarded-For", "198.51.100.1").status(), "attempt " + i);
            }
            Resp locked = h.postWithHeaders("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD),
                    "X-Forwarded-For", "198.51.100.1");
            assertEquals(429, locked.status());
            assertEquals("locked", locked.body().get("error").asText());
            assertEquals(true, locked.raw().headers().firstValue("Retry-After").isPresent());
            assertEquals(200, h.postWithHeaders("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD),
                    "X-Forwarded-For", "198.51.100.2").status());
        }
    }

    @Test
    void pairingUsesTheSameClientAddress() throws Exception {
        try (Harness h = Harness.start(settings("127.0.0.1"))) {
            String body = StationIT.pairBody("NOPE-NOPE", "pem", "Bar");
            for (int i = 0; i < Server.PAIR_ATTEMPTS_PER_MINUTE; i++) {
                int status = h.postWithHeaders("/api/stations/pair", body, "X-Forwarded-For", "203.0.113.5").status();
                assertEquals(true, status != 429, "attempt " + i + " got " + status);
            }
            assertEquals(429, h.postWithHeaders("/api/stations/pair", body, "X-Forwarded-For", "203.0.113.5").status());
            assertEquals(true, h.postWithHeaders("/api/stations/pair", body, "X-Forwarded-For", "203.0.113.6").status() != 429);
        }
    }
}
