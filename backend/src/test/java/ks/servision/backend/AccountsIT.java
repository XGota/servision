package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.DRITA;
import static ks.servision.backend.Harness.DRITA_EMAIL;
import static ks.servision.backend.Harness.DRITA_PASSWORD;
import static ks.servision.backend.Harness.OPS;
import static ks.servision.backend.Harness.STAFF_CODE;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.ownerBody;
import static ks.servision.backend.Harness.staffBody;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Password change, owner password reset, and re-enabling users and members. */
class AccountsIT {
    static final String NEW_PASSWORD = "a-brand-new-password";
    static final String ME_PASSWORD = "/api/me/password";
    Harness h;

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
    }

    @AfterEach
    void stop() {
        h.close();
    }

    static String change(String current, String next) {
        return Json.MAPPER.createObjectNode().put("currentPassword", current).put("newPassword", next).toString();
    }

    String ownerLogin(String password) throws Exception {
        Resp r = h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, password));
        return r.status() == 200 ? r.body().get("token").asText() : null;
    }

    // ---- change password ----

    @Test
    void changingThePasswordEndsTheOtherSessionsButNotThisOne() throws Exception {
        String mine = ownerLogin(DRITA_PASSWORD);
        String other = ownerLogin(DRITA_PASSWORD);
        Resp r = h.post(mine, ME_PASSWORD, change(DRITA_PASSWORD, NEW_PASSWORD));
        assertEquals(200, r.status());
        assertEquals(1, r.body().get("sessionsRevoked").asInt());
        assertEquals(200, h.get(mine, "/api/me").status());
        assertEquals(401, h.get(other, "/api/me").status());
        assertEquals(null, ownerLogin(DRITA_PASSWORD));
        assertTrue(ownerLogin(NEW_PASSWORD) != null);
        // audited, without the passwords
        assertEquals(1, h.count("select count(*) from audit_log where action = 'password.change' and actor_user_id = ?::uuid", DRITA));
        assertEquals(0, h.count("select count(*) from audit_log where details::text like '%' || ? || '%'", NEW_PASSWORD));
        assertEquals(0, h.count("select count(*) from audit_log where details::text like '%' || ? || '%'", DRITA_PASSWORD));
    }

    @Test
    void aWrongCurrentPasswordChangesNothingAndGuessesAreLockedOut() throws Exception {
        String mine = ownerLogin(DRITA_PASSWORD);
        Resp bad = h.post(mine, ME_PASSWORD, change("nope-nope-nope", NEW_PASSWORD));
        assertEquals(403, bad.status());
        assertEquals("wrong_password", bad.body().get("error").asText());
        assertTrue(ownerLogin(DRITA_PASSWORD) != null);
        for (int i = 0; i < 4; i++) assertEquals(403, h.post(mine, ME_PASSWORD, change("nope-nope-nope", NEW_PASSWORD)).status());
        // five failures: even the right password is refused for a while, here and at login
        Resp locked = h.post(mine, ME_PASSWORD, change(DRITA_PASSWORD, NEW_PASSWORD));
        assertEquals(429, locked.status());
        assertTrue(locked.raw().headers().firstValue("Retry-After").isPresent());
        assertEquals("locked", locked.body().get("error").asText());
        assertEquals(null, ownerLogin(DRITA_PASSWORD));
    }

    @Test
    void theNewPasswordIsChecked() throws Exception {
        String mine = ownerLogin(DRITA_PASSWORD);
        Resp shortPw = h.post(mine, ME_PASSWORD, change(DRITA_PASSWORD, "short"));
        assertEquals(422, shortPw.status());
        assertEquals("invalid_newPassword", shortPw.body().get("error").asText());
        assertEquals(422, h.post(mine, ME_PASSWORD, "{\"newPassword\":\"long-enough-pw\"}").status());
        assertEquals(400, h.post(mine, ME_PASSWORD, "[]").status());
        assertEquals(400, h.post(mine, ME_PASSWORD, "nope").status());
        assertTrue(ownerLogin(DRITA_PASSWORD) != null);
    }

    @Test
    void pinOnlyStaffAndStationsHaveNoPasswordToChange() throws Exception {
        assertEquals(403, h.post(h.arta(), ME_PASSWORD, change("x", NEW_PASSWORD)).status());
        assertEquals(401, h.post(null, ME_PASSWORD, change("x", NEW_PASSWORD)).status());
    }

    // ---- admin: reset an owner's password, re-enable a user ----

    @Test
    void anAdminResetsAnOwnersPasswordAndSeesTheTemporaryOneOnce() throws Exception {
        String owner = ownerLogin(DRITA_PASSWORD);
        for (int i = 0; i < 5; i++) assertEquals(null, ownerLogin("wrong-" + i)); // locked out
        Resp r = h.post(h.admin(), "/api/admin/users/" + DRITA + "/reset-password", "");
        assertEquals(200, r.status());
        String temporary = r.body().get("temporaryPassword").asText();
        assertEquals(PlatformAdmin.TEMP_PASSWORD_LENGTH, temporary.length());
        assertEquals(DRITA_EMAIL, r.body().get("email").asText());
        assertTrue(r.body().get("sessionsRevoked").asInt() >= 1);
        assertEquals(401, h.get(owner, "/api/me").status());
        assertEquals(null, ownerLogin(DRITA_PASSWORD));
        assertTrue(ownerLogin(temporary) != null, "the lockout was lifted and the temporary password works");
        // audited, never with the password
        assertEquals(1, h.count("select count(*) from audit_log where action = 'admin.owner_password_reset'"
                + " and actor_user_id = ?::uuid and details->>'userId' = ?", OPS, DRITA));
        assertEquals(0, h.count("select count(*) from audit_log where details::text like '%' || ? || '%'", temporary));
        // and the owner can now change it
        assertEquals(200, h.post(ownerLogin(temporary), ME_PASSWORD, change(temporary, NEW_PASSWORD)).status());
    }

    @Test
    void onlyAnOwnerWhoIsNotAnAdminCanBeReset() throws Exception {
        String admin = h.admin();
        Resp waiter = h.post(admin, "/api/admin/users/" + ARTA + "/reset-password", "");
        assertEquals(409, waiter.status());
        assertEquals("not_an_owner", waiter.body().get("error").asText());
        assertEquals("cannot_reset_admin", h.post(admin, "/api/admin/users/" + OPS + "/reset-password", "").body().get("error").asText());
        assertEquals(404, h.post(admin, "/api/admin/users/00000000-0000-4000-8000-0000000009aa/reset-password", "").status());
        assertEquals(200, h.post(admin, "/api/admin/users/" + DRITA + "/disable", "").status());
        assertEquals("user_disabled", h.post(admin, "/api/admin/users/" + DRITA + "/reset-password", "").body().get("error").asText());
    }

    @Test
    void anAdminReEnablesADisabledUser() throws Exception {
        String admin = h.admin();
        assertEquals(200, h.post(admin, "/api/admin/users/" + DRITA + "/disable", "").status());
        assertEquals(null, ownerLogin(DRITA_PASSWORD));
        Resp r = h.post(admin, "/api/admin/users/" + DRITA + "/enable", "");
        assertEquals(200, r.status());
        assertTrue(r.body().get("wasDisabled").asBoolean());
        assertTrue(ownerLogin(DRITA_PASSWORD) != null);
        assertEquals(1, h.count("select count(*) from audit_log where action = 'admin.user_enable'"));
        // enabling an enabled user changes and audits nothing
        assertFalse(h.post(admin, "/api/admin/users/" + DRITA + "/enable", "").body().get("wasDisabled").asBoolean());
        assertEquals(1, h.count("select count(*) from audit_log where action = 'admin.user_enable'"));
        assertEquals(404, h.post(admin, "/api/admin/users/00000000-0000-4000-8000-0000000009aa/enable", "").status());
    }

    // ---- owner: re-enable a member ----

    @Test
    void anOwnerReEnablesAMemberWhoNeedsANewPin() throws Exception {
        String owner = h.owner();
        String base = "/api/venues/" + VENUE + "/staff/" + ARTA;
        assertEquals(200, h.post(owner, base + "/disable", "").status());
        assertEquals(401, h.post("/api/auth/staff", staffBody(STAFF_CODE, "1234")).status());

        Resp r = h.post(owner, base + "/enable", "");
        assertEquals(200, r.status());
        assertFalse(r.body().get("disabled").asBoolean());
        assertFalse(r.body().get("hasPin").asBoolean(), "the old PIN is discarded: it may have been given to someone else");
        assertEquals(401, h.post("/api/auth/staff", staffBody(STAFF_CODE, "1234")).status());
        assertEquals(200, h.put(owner, base + "/pin", "{\"pin\":\"2468\"}").status());
        assertEquals(200, h.post("/api/auth/staff", staffBody(STAFF_CODE, "2468")).status());
        assertEquals(1, h.count("select count(*) from audit_log where action = 'staff.enable'"));

        // enabling an active member is a no-op
        Resp again = h.post(owner, base + "/enable", "");
        assertEquals(200, again.status());
        assertTrue(again.body().get("hasPin").asBoolean());
        assertEquals(1, h.count("select count(*) from audit_log where action = 'staff.enable'"));
    }

    @Test
    void reEnablingRespectsRolesAndPlatformDisables() throws Exception {
        String owner = h.owner();
        String manager = h.manager("4321");
        String venueStaff = "/api/venues/" + VENUE + "/staff/";
        assertEquals(404, h.post(owner, venueStaff + "00000000-0000-4000-8000-0000000009aa/enable", "").status());
        assertEquals("cannot_modify_owner", h.post(manager, venueStaff + DRITA + "/enable", "").body().get("error").asText());
        assertEquals(403, h.post(h.arta(), venueStaff + ARTA + "/enable", "").status());
        // a manager may re-enable a waiter
        assertEquals(200, h.post(manager, venueStaff + ARTA + "/disable", "").status());
        assertEquals(200, h.post(manager, venueStaff + ARTA + "/enable", "").status());
        // the platform disabled Arta: the venue cannot undo that
        assertEquals(200, h.post(h.admin(), "/api/admin/users/" + ARTA + "/disable", "").status());
        assertEquals(200, h.post(owner, venueStaff + ARTA + "/disable", "").status());
        Resp r = h.post(owner, venueStaff + ARTA + "/enable", "");
        assertEquals(409, r.status());
        assertEquals("user_disabled", r.body().get("error").asText());
    }
}
