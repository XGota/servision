package ks.servision.backend;

import static ks.servision.backend.Harness.*;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;

import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Lockout is per subject and client address, with a much higher ceiling over all addresses. */
class AuthLockoutIT {
    Harness h;
    TestClock clock;

    @BeforeEach
    void start() throws Exception {
        clock = new TestClock();
        h = Harness.start(Settings.withoutEscalation().withAuth(AuthSettings.forTests().withClock(clock)));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    @Test
    void fiveWrongPasswordsLockOnlyThatAddress() throws Exception {
        for (int i = 0; i < 5; i++) {
            assertInstanceOf(Auth.Login.Denied.class, h.auth.loginOwner(DRITA_EMAIL, "wrong" + i, "198.51.100.1"));
        }
        assertInstanceOf(Auth.Login.Locked.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "198.51.100.1"));
        assertInstanceOf(Auth.Login.Granted.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "198.51.100.2"));
    }

    @Test
    void failuresFromManyAddressesStillLockTheSubjectAtTheCeiling() throws Exception {
        for (int i = 0; i < AuthSettings.MAX_SUBJECT_FAILURES; i++) {
            assertInstanceOf(Auth.Login.Denied.class, h.auth.loginOwner(DRITA_EMAIL, "wrong", "203.0.113." + i));
        }
        assertInstanceOf(Auth.Login.Locked.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "192.0.2.77"));
    }

    @Test
    void wrongPinsFromOnePhoneDoNotLockTheVenueForOthers() throws Exception {
        for (int i = 0; i < 5; i++) {
            assertInstanceOf(Auth.Login.Denied.class, h.auth.loginStaff(STAFF_CODE, "000" + i, "198.51.100.1"));
        }
        assertInstanceOf(Auth.Login.Locked.class, h.auth.loginStaff(STAFF_CODE, "1234", "198.51.100.1"));
        assertInstanceOf(Auth.Login.Granted.class, h.auth.loginStaff(STAFF_CODE, "1234", "198.51.100.2"));
    }

    @Test
    void anIpv6SlashSixtyFourIsOneAddressForLockout() throws Exception {
        for (int i = 0; i < 5; i++) {
            assertInstanceOf(Auth.Login.Denied.class, h.auth.loginOwner(DRITA_EMAIL, "wrong", "2001:db8:0:1::" + (i + 1)));
        }
        assertInstanceOf(Auth.Login.Locked.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "2001:db8:0:1::99"));
        assertEquals(Auth.Login.Granted.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "2001:db8:0:2::1").getClass());
    }
}
