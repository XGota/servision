package ks.servision.backend;

import static ks.servision.backend.Harness.*;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;

import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** What a user types cannot pose as part of the lockout key, and text the database cannot hold is a 400. */
class LoginSeparatorIT {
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
    void aControlCharacterInTheEmailIsRefusedAndTheOwnerIsNeverLockedOut() throws Exception {
        for (int n = 0; n < 60; n++) {
            Resp r = h.post("/api/auth/owner", "{\"email\":\"" + DRITA_EMAIL + "\\u001f" + n + "\",\"password\":\"x\"}");
            assertEquals(400, r.status(), "attempt " + n);
            assertEquals("invalid_body", r.body().get("error").asText());
        }
        assertEquals(0, h.count("select count(*) from login_attempt"), "refused before any lookup");
        assertEquals(200, h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD)).status());
    }

    @Test
    void aControlCharacterInTheVenueCodeOrPinIsRefused() throws Exception {
        assertEquals(400, h.post("/api/auth/staff", "{\"venueCode\":\"" + STAFF_CODE + "\\u001f1\",\"pin\":\"1234\"}").status());
        assertEquals(400, h.post("/api/auth/staff", "{\"venueCode\":\"" + STAFF_CODE + "\\u007f\",\"pin\":\"1234\"}").status());
        assertEquals(400, h.post("/api/auth/staff", "{\"venueCode\":\"" + STAFF_CODE + "\",\"pin\":\"12\\u00134\"}").status());
        assertEquals(400, h.post("/api/auth/admin",
                "{\"email\":\"a@b.c\\u001f1\",\"password\":\"x\",\"totp\":\"123456\"}").status());
    }

    @Test
    void aControlCharacterInAPasswordChangeIsRefused() throws Exception {
        String owner = h.owner();
        assertEquals(400, h.post(owner, "/api/me/password",
                "{\"currentPassword\":\"x\\u001f1\",\"newPassword\":\"" + "n".repeat(12) + "\"}").status());
        assertEquals(400, h.post(owner, "/api/me/password",
                "{\"currentPassword\":\"" + DRITA_PASSWORD + "\",\"newPassword\":\"" + "n".repeat(12) + "\\u0007\"}").status());
    }

    @Test
    void theCeilingCountsTheSubjectWhateverTheAddressAndThePerAddressCheckOnlyItsOwn() throws Exception {
        // one failure each from MAX_SUBJECT_FAILURES addresses: no address reaches 5, the subject ceiling locks
        for (int i = 0; i < AuthSettings.MAX_SUBJECT_FAILURES; i++) {
            assertInstanceOf(Auth.Login.Denied.class, h.auth.loginOwner(DRITA_EMAIL, "wrong", "203.0.113." + i));
        }
        assertEquals(AuthSettings.MAX_SUBJECT_FAILURES,
                h.count("select count(*) from login_attempt where subject = ? and address is not null", "email:" + DRITA_EMAIL));
        assertInstanceOf(Auth.Login.Locked.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "192.0.2.77"));
        // the admin reset forgets every address of the subject
        try (var c = h.ds.getConnection()) {
            Auth.clearLockout(c, "email:" + DRITA_EMAIL);
        }
        assertEquals(0, h.count("select count(*) from login_attempt where subject = ?", "email:" + DRITA_EMAIL));
        assertInstanceOf(Auth.Login.Granted.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "192.0.2.77"));
    }

    @Test
    void oldRowsWithoutAnAddressCountOnlyTowardTheCeiling() throws Exception {
        for (int i = 0; i < 5; i++) {
            h.update("insert into login_attempt (subject, success, attempted_at) values (?, false, now())", "email:" + DRITA_EMAIL);
        }
        assertInstanceOf(Auth.Login.Granted.class, h.auth.loginOwner(DRITA_EMAIL, DRITA_PASSWORD, "198.51.100.1"));
    }

    @Test
    void aNulInATextFieldIsA400NotA500() throws Exception {
        String owner = h.owner();
        String menu = "/api/venues/" + VENUE + "/menu";
        Resp cat = h.post(owner, menu + "/categories", "{\"nameSq\":\"Ushqim\",\"nameEn\":\"Food\",\"sortOrder\":3}");
        assertEquals(201, cat.status());
        String catId = cat.body().get("id").asText();
        Resp item = h.post(owner, menu + "/items", "{\"categoryId\":\"" + catId
                + "\",\"nameSq\":\"Pi\\u0000ca\",\"nameEn\":\"Pizza\",\"priceE4\":55000,\"vatLetter\":\"E\"}");
        assertEquals(400, item.status());
        assertEquals("invalid_body", item.body().get("error").asText());
        Resp category = h.post(owner, menu + "/categories", "{\"nameSq\":\"A\\u0000\",\"nameEn\":\"Food\",\"sortOrder\":3}");
        assertEquals(400, category.status());
    }
}
