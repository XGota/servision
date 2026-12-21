package ks.servision.backend;

import static ks.servision.backend.Harness.DRITA;
import static ks.servision.backend.Harness.DRITA_EMAIL;
import static ks.servision.backend.Harness.DRITA_PASSWORD;
import static ks.servision.backend.Harness.OPS;
import static ks.servision.backend.Harness.OPS_EMAIL;
import static ks.servision.backend.Harness.OPS_PASSWORD;
import static ks.servision.backend.Harness.STAFF_CODE;
import static ks.servision.backend.Harness.TASK_CALL_T3;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.adminBody;
import static ks.servision.backend.Harness.opsTotp;
import static ks.servision.backend.Harness.ownerBody;
import static ks.servision.backend.Harness.staffBody;
import static ks.servision.backend.Harness.tableId;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Logins (right, wrong, locked out), sessions (expiry, logout), roles, venue checks, TOTP and the audit trail. */
class AuthIT {
    static final String OTHER_VENUE = "00000000-0000-4000-8000-0000000000a1";
    static final String OTHER_OWNER = "other@owner.test";
    static final String OTHER_PASSWORD = "other-owner-password";
    static final String INVALID = "invalid_credentials";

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

    Resp owner(String email, String password) throws Exception {
        return h.post("/api/auth/owner", ownerBody(email, password));
    }

    Resp staff(String code, String pin) throws Exception {
        return h.post("/api/auth/staff", staffBody(code, pin));
    }

    Resp admin(String email, String password, String totp) throws Exception {
        return h.post("/api/auth/admin", adminBody(email, password, totp));
    }

    String tokenOf(Resp login) {
        assertEquals(200, login.status(), String.valueOf(login.body()));
        return login.body().get("token").asText();
    }

    /** A second venue with its own owner, to prove venues are walled off from each other. */
    String otherVenueOwner() throws Exception {
        h.update("insert into venue (id, name, staff_code) values (?::uuid, 'Other Bar', 'OTHER')", OTHER_VENUE);
        h.update("insert into app_user (id, email, display_name, password_hash) values"
                + " ('00000000-0000-4000-8000-0000000000b1', ?, 'Other', ?)", OTHER_OWNER, Passwords.hash(OTHER_PASSWORD));
        h.update("insert into membership (user_id, venue_id, role) values"
                + " ('00000000-0000-4000-8000-0000000000b1', ?::uuid, 'owner')", OTHER_VENUE);
        return tokenOf(owner(OTHER_OWNER, OTHER_PASSWORD));
    }

    // ---- owner login ----

    @Test
    void ownerLoginReturnsATokenTheUserAndMemberships() throws Exception {
        Resp r = owner(DRITA_EMAIL, DRITA_PASSWORD);
        assertEquals(200, r.status());
        String token = r.body().get("token").asText();
        assertTrue(token.matches("[A-Za-z0-9_-]{43}"), "32 random bytes, base64url: " + token);
        assertEquals(DRITA, r.body().at("/user/id").asText());
        assertEquals("Drita", r.body().at("/user/displayName").asText());
        assertEquals(DRITA_EMAIL, r.body().at("/user/email").asText());
        assertFalse(r.body().at("/user/isAdmin").asBoolean());
        assertEquals("user", r.body().at("/session/kind").asText());
        assertFalse(r.body().at("/session/admin").asBoolean());
        assertEquals("2026-11-30T12:00:00Z", r.body().at("/session/expiresAt").asText(), "30 days");
        assertEquals(1, r.body().get("memberships").size());
        JsonNode m = r.body().get("memberships").get(0);
        assertEquals(VENUE, m.get("venueId").asText());
        assertEquals("Kafe Liria", m.get("venueName").asText());
        assertEquals("owner", m.get("role").asText());

        // /api/me says the same without the token
        Resp me = h.get(token, "/api/me");
        assertEquals(200, me.status());
        assertEquals(DRITA, me.body().at("/user/id").asText());
        assertEquals("owner", me.body().at("/memberships/0/role").asText());
        assertNull(me.body().get("token"));
    }

    @Test
    void onlyTheHashOfTheTokenIsStored() throws Exception {
        String token = tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD));
        String expected = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes()));
        assertEquals(List.of(expected), h.strings("select encode(token_hash, 'hex') from session"));
        assertEquals(0, h.count("select count(*) from session where encode(token_hash, 'escape') like '%' || ? || '%'", token));
    }

    @Test
    void emailIsCaseInsensitive() throws Exception {
        assertEquals(200, owner("  DRITA@KafeLiria.TEST ", DRITA_PASSWORD).status());
    }

    @Test
    void unknownUserAndWrongPasswordGetTheSameAnswer() throws Exception {
        Resp wrong = owner(DRITA_EMAIL, "not-the-password");
        Resp unknown = owner("nobody@kafeliria.test", "whatever");
        Resp waiter = owner("arta@kafeliria.test", "whatever"); // a waiter has no e-mail login
        for (Resp r : List.of(wrong, unknown, waiter)) {
            assertEquals(401, r.status());
            assertEquals("{\"error\":\"" + INVALID + "\"}", r.body().toString());
        }
        assertEquals(400, h.post("/api/auth/owner", "{}").status());
        assertEquals(400, h.post("/api/auth/owner", "garbage").status());
    }

    @Test
    void disabledUserCannotSignInAndLosesTheirSessions() throws Exception {
        String token = tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD));
        h.update("update app_user set disabled = true where id = ?::uuid", DRITA);
        assertEquals(401, h.get(token, "/api/me").status());
        assertEquals(401, owner(DRITA_EMAIL, DRITA_PASSWORD).status());
    }

    @Test
    void ownerLoginLocksAfterFiveFailuresForFiveMinutes() throws Exception {
        for (int i = 0; i < 5; i++) assertEquals(401, owner(DRITA_EMAIL, "wrong" + i).status());
        // even the right password is refused while locked
        Resp locked = owner(DRITA_EMAIL, DRITA_PASSWORD);
        assertEquals(429, locked.status());
        assertEquals("locked", locked.body().get("error").asText());
        long retry = Long.parseLong(locked.raw().headers().firstValue("Retry-After").orElseThrow());
        assertTrue(retry > 295 && retry <= 300, "Retry-After " + retry);
        assertEquals(retry, locked.body().get("retryAfter").asLong());

        clock.advance(Duration.ofMinutes(4));
        assertEquals(429, owner(DRITA_EMAIL, DRITA_PASSWORD).status());
        clock.advance(Duration.ofMinutes(1).plusSeconds(1));
        assertEquals(200, owner(DRITA_EMAIL, DRITA_PASSWORD).status());
    }

    @Test
    void unknownEmailsLockLikeKnownOnesSoLockoutRevealsNothing() throws Exception {
        for (int i = 0; i < 5; i++) assertEquals(401, owner("ghost@nowhere.test", "x").status());
        assertEquals(429, owner("ghost@nowhere.test", "x").status());
        // other e-mails are unaffected
        assertEquals(200, owner(DRITA_EMAIL, DRITA_PASSWORD).status());
    }

    @Test
    void failuresOlderThanFifteenMinutesDoNotCount() throws Exception {
        for (int i = 0; i < 4; i++) assertEquals(401, owner(DRITA_EMAIL, "wrong").status());
        clock.advance(Duration.ofMinutes(16));
        assertEquals(401, owner(DRITA_EMAIL, "wrong").status());
        assertEquals(200, owner(DRITA_EMAIL, DRITA_PASSWORD).status(), "one recent failure only");
    }

    // ---- staff login ----

    @Test
    void staffLoginWithVenueCodeAndPin() throws Exception {
        Resp r = staff(STAFF_CODE, "1234");
        assertEquals(200, r.status());
        assertEquals(Harness.ARTA, r.body().at("/user/id").asText());
        assertEquals("Arta", r.body().at("/user/displayName").asText());
        assertEquals("staff", r.body().at("/session/kind").asText());
        assertEquals(VENUE, r.body().at("/session/venueId").asText());
        assertEquals("waiter", r.body().at("/memberships/0/role").asText());
        assertEquals(1, r.body().get("memberships").size());
        assertEquals(Harness.BLERIM, staff("liria", "5678").body().at("/user/id").asText(), "code is case-insensitive");
        assertEquals(Harness.ARTA, h.get(r.body().get("token").asText(), "/api/me").body().at("/user/id").asText());
    }

    @Test
    void wrongPinUnknownCodeAndMalformedPinAreIndistinguishable() throws Exception {
        for (Resp r : List.of(staff(STAFF_CODE, "9999"), staff("NOPE", "1234"), staff(STAFF_CODE, "12"),
                staff(STAFF_CODE, "abcd"), staff(STAFF_CODE, "1234567"))) {
            assertEquals(401, r.status());
            assertEquals("{\"error\":\"" + INVALID + "\"}", r.body().toString());
        }
        assertEquals(400, h.post("/api/auth/staff", "{\"venueCode\":\"LIRIA\"}").status());
    }

    @Test
    void pinLockoutFiveWrongTriesLockTheVenueCodeForFiveMinutes() throws Exception {
        for (int i = 0; i < 5; i++) assertEquals(401, staff(STAFF_CODE, "000" + i).status());
        Resp locked = staff(STAFF_CODE, "1234");
        assertEquals(429, locked.status(), "the right PIN does not help while locked");
        assertTrue(locked.raw().headers().firstValue("Retry-After").isPresent());
        assertEquals(429, staff("liria", "1234").status(), "same code in another case");
        clock.advance(Duration.ofMinutes(5).plusSeconds(1));
        assertEquals(200, staff(STAFF_CODE, "1234").status());
    }

    // ---- admin login and TOTP ----

    @Test
    void adminLoginNeedsPasswordAndCurrentTotp() throws Exception {
        Resp r = admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant()));
        assertEquals(200, r.status());
        assertEquals(OPS, r.body().at("/user/id").asText());
        assertTrue(r.body().at("/user/isAdmin").asBoolean());
        assertTrue(r.body().at("/session/admin").asBoolean());
        assertEquals("2026-11-01T00:00:00Z", r.body().at("/session/expiresAt").asText(), "12 hours");
        assertEquals(0, r.body().get("memberships").size());

        clock.advance(Duration.ofSeconds(90));
        for (Resp bad : List.of(
                admin(OPS_EMAIL, OPS_PASSWORD, "000000"),
                admin(OPS_EMAIL, "wrong", opsTotp(clock.instant())),
                admin("ghost@servision.test", OPS_PASSWORD, opsTotp(clock.instant())),
                admin(DRITA_EMAIL, DRITA_PASSWORD, opsTotp(clock.instant())), // not an admin
                admin(OPS_EMAIL, OPS_PASSWORD, "12345"))) {
            assertEquals(401, bad.status());
            assertEquals("{\"error\":\"" + INVALID + "\"}", bad.body().toString());
        }
        assertEquals(400, h.post("/api/auth/admin", "{\"email\":\"a\",\"password\":\"b\"}").status());
    }

    @Test
    void theOwnerEndpointNeverGivesAnAdminSession() throws Exception {
        Resp r = owner(OPS_EMAIL, OPS_PASSWORD);
        assertEquals(200, r.status());
        assertFalse(r.body().at("/session/admin").asBoolean(), "no TOTP, no admin");
        assertTrue(r.body().at("/user/isAdmin").asBoolean());
    }

    @Test
    void aTotpCodeCannotBeUsedTwice() throws Exception {
        String code = opsTotp(clock.instant());
        assertEquals(200, admin(OPS_EMAIL, OPS_PASSWORD, code).status());
        Resp replay = admin(OPS_EMAIL, OPS_PASSWORD, code);
        assertEquals(401, replay.status());
        assertEquals("{\"error\":\"" + INVALID + "\"}", replay.body().toString(), "the caller cannot tell a replay");
        assertEquals("totp_replay", h.strings("select details->>'reason' from audit_log"
                + " where action = 'login.failure' order by id desc limit 1").get(0));

        // the next 30-second step has a fresh code; the old one stays dead, also inside the +-1 window
        clock.advance(Duration.ofSeconds(30));
        assertEquals(401, admin(OPS_EMAIL, OPS_PASSWORD, code).status());
        assertEquals(200, admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant())).status());
    }

    @Test
    void totpAcceptsOneStepOfClockDriftNotTwo() throws Exception {
        Resp early = admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant().minusSeconds(30)));
        assertEquals(200, early.status(), "previous step");
        clock.advance(Duration.ofMinutes(10));
        assertEquals(200, admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant().plusSeconds(30))).status(), "next step");
        clock.advance(Duration.ofMinutes(10));
        assertEquals(401, admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant().minusSeconds(60))).status());
        assertEquals(401, admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant().plusSeconds(60))).status());
    }

    @Test
    void totpGuessesCountTowardTheLockout() throws Exception {
        for (int i = 0; i < 5; i++) assertEquals(401, admin(OPS_EMAIL, OPS_PASSWORD, "00000" + i).status());
        assertEquals(429, admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant())).status());
        // the e-mail is the lockout subject, so the owner endpoint is locked as well
        assertEquals(429, owner(OPS_EMAIL, OPS_PASSWORD).status());
    }

    @Test
    void totpSecretIsEncryptedAtRestAndBoundToItsUser() throws Exception {
        String stored = h.strings("select totp_secret from app_user where id = ?::uuid", OPS).get(0);
        assertTrue(stored.startsWith("v1:"));
        assertFalse(stored.contains(Totp.DEV_SECRET_BASE32));
        // copying the ciphertext to another admin row does not yield a usable secret
        h.update("update app_user set is_admin = true, totp_secret = ? where id = ?::uuid", stored, DRITA);
        Resp r = admin(DRITA_EMAIL, DRITA_PASSWORD, opsTotp(clock.instant()));
        assertEquals(401, r.status());
        assertEquals("totp_unreadable", h.strings("select details->>'reason' from audit_log"
                + " where action = 'login.failure' order by id desc limit 1").get(0));
    }

    // ---- sessions: expiry and logout ----

    @Test
    void userAndStaffSessionsLastThirtyDaysAdminSessionsTwelveHours() throws Exception {
        String owner = tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD));
        String waiter = tokenOf(staff(STAFF_CODE, "1234"));
        String ops = tokenOf(admin(OPS_EMAIL, OPS_PASSWORD, opsTotp(clock.instant())));

        clock.advance(Duration.ofHours(11).plusMinutes(59));
        assertEquals(200, h.get(ops, "/api/me").status());
        clock.advance(Duration.ofMinutes(2));
        assertEquals(401, h.get(ops, "/api/me").status(), "admin sessions are absolute at 12 h");
        assertEquals(200, h.get(owner, "/api/me").status());

        clock.advance(Duration.ofDays(29));
        assertEquals(200, h.get(owner, "/api/me").status());
        assertEquals(200, h.get(waiter, "/api/me").status());
        clock.advance(Duration.ofDays(1));
        assertEquals(401, h.get(owner, "/api/me").status());
        assertEquals(401, h.get(waiter, "/api/me").status());
    }

    @Test
    void logoutRevokesTheSessionAndOnlyThatSession() throws Exception {
        String first = tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD));
        String second = tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD));
        assertEquals(204, h.post(first, "/api/auth/logout", "").status());
        assertEquals(401, h.get(first, "/api/me").status());
        assertEquals(401, h.post(first, "/api/auth/logout", "").status(), "already signed out");
        assertEquals(200, h.get(second, "/api/me").status());
        assertEquals(1, h.count("select count(*) from session where revoked_at is not null"));
    }

    @Test
    void missingMalformedAndUnknownTokensAreAll401() throws Exception {
        assertEquals(401, h.get("/api/me").status());
        assertEquals("Bearer", h.get("/api/me").raw().headers().firstValue("WWW-Authenticate").orElseThrow());
        assertEquals(401, h.get("not-a-token", "/api/me").status());
        assertEquals(401, h.get("A".repeat(43), "/api/me").status());
        assertEquals(401, h.get("A".repeat(500), "/api/me").status());
        HttpRequest basic = HttpRequest.newBuilder(URI.create(h.base + "/api/me"))
                .header("Authorization", "Basic " + tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD))).build();
        assertEquals(401, h.http.send(basic, HttpResponse.BodyHandlers.ofString()).statusCode(), "wrong scheme");
        HttpRequest lower = HttpRequest.newBuilder(URI.create(h.base + "/api/me"))
                .header("Authorization", "bearer " + tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD))).build();
        assertEquals(200, h.http.send(lower, HttpResponse.BodyHandlers.ofString()).statusCode(), "scheme is case-insensitive");
    }

    // ---- roles and venues ----

    @Test
    void aWaiterCannotOverrideATableButAnOwnerOrManagerCan() throws Exception {
        String url = "/api/tables/" + tableId(7) + "/state";
        Resp denied = h.post(h.arta(), url, "{\"state\":\"free\"}");
        assertEquals(403, denied.status());
        assertEquals("forbidden", denied.body().get("error").asText());
        assertEquals("needs_clearing", h.tableState(7));
        assertEquals(0, h.count("select count(*) from audit_log where action = 'table.override'"));

        assertEquals(200, h.post(h.owner(), url, "{\"state\":\"free\"}").status());
        assertEquals("free", h.tableState(7));

        // promote Blerim: his existing session picks up the new role at once
        String blerim = h.blerim();
        assertEquals(403, h.post(blerim, "/api/tables/" + tableId(8) + "/state", "{\"state\":\"seated\"}").status());
        h.update("update membership set role = 'manager' where user_id = ?::uuid", Harness.BLERIM);
        assertEquals(200, h.post(blerim, "/api/tables/" + tableId(8) + "/state", "{\"state\":\"seated\"}").status());
    }

    @Test
    void waitersCanReadAcceptAndFinishInTheirVenue() throws Exception {
        assertEquals(200, h.get(h.arta(), "/api/venues/" + VENUE + "/tables").status());
        assertEquals(200, h.get(h.arta(), "/api/venues/" + VENUE + "/tasks").status());
        Resp accepted = h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/accept", "");
        assertEquals(200, accepted.status());
        assertEquals(Harness.ARTA, accepted.body().get("acceptedBy").asText());
        assertEquals(200, h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/done", "").status());
    }

    @Test
    void anotherVenuesOwnerGets403EverywhereOnThisVenue() throws Exception {
        String other = otherVenueOwner();
        Resp tables = h.get(other, "/api/venues/" + VENUE + "/tables");
        assertEquals(403, tables.status());
        assertEquals("forbidden", tables.body().get("error").asText());
        assertEquals(403, h.get(other, "/api/venues/" + VENUE + "/tasks").status());
        assertEquals(403, h.post(other, "/api/tasks/" + TASK_CALL_T3 + "/accept", "").status());
        assertEquals(403, h.post(other, "/api/tasks/" + TASK_CALL_T3 + "/done", "").status());
        assertEquals(403, h.post(other, "/api/tables/" + tableId(7) + "/state", "{\"state\":\"free\"}").status());
        // nothing happened
        assertEquals("needs_clearing", h.tableState(7));
        assertEquals(3, h.get(h.owner(), "/api/venues/" + VENUE + "/tasks").body().size());
        // their own venue works, and is empty
        assertEquals(200, h.get(other, "/api/venues/" + OTHER_VENUE + "/tables").status());
        assertEquals(0, h.get(other, "/api/venues/" + OTHER_VENUE + "/tables").body().size());
        // and our owner is walled off from theirs
        assertEquals(403, h.get(h.owner(), "/api/venues/" + OTHER_VENUE + "/tables").status());
    }

    @Test
    void aStaffSessionIsLimitedToTheVenueWhoseCodeWasTyped() throws Exception {
        h.update("insert into venue (id, name, staff_code) values (?::uuid, 'Other Bar', 'OTHER')", OTHER_VENUE);
        h.update("insert into membership (user_id, venue_id, role) values (?::uuid, ?::uuid, 'waiter')", Harness.ARTA, OTHER_VENUE);
        String staffSession = h.arta();
        assertEquals(1, h.get(staffSession, "/api/me").body().get("memberships").size());
        assertEquals(403, h.get(staffSession, "/api/venues/" + OTHER_VENUE + "/tables").status());
        // Arta signing in with an e-mail would see both; she has none, so a user session cannot exist for her
    }

    @Test
    void stationSessionsCanOnlyReadTheirOwnVenueOverHttp() throws Exception {
        String station = h.auth.issueSession(null, "station", java.util.UUID.fromString(VENUE), false, Duration.ofDays(365));
        Resp me = h.get(station, "/api/me");
        assertEquals(200, me.status());
        assertEquals("station", me.body().at("/session/kind").asText());
        assertEquals(VENUE, me.body().at("/session/venueId").asText());
        assertTrue(me.body().get("user").isNull());
        assertEquals(200, h.get(station, "/api/venues/" + VENUE + "/tables").status());
        assertEquals(403, h.post(station, "/api/tasks/" + TASK_CALL_T3 + "/accept", "").status());
        assertEquals(403, h.post(station, "/api/tables/" + tableId(7) + "/state", "{\"state\":\"free\"}").status());
    }

    // ---- every route ----

    @Test
    void everyRouteExceptGuestHealthAndLoginAnswers401WithoutASession() throws Exception {
        String uuid = "00000000-0000-4000-8000-0000000009ff";
        int checked = 0;
        for (Routes.Endpoint e : Routes.ENDPOINTS) {
            String path = e.path().replaceAll("\\{[^}]+\\}", uuid);
            if (e.access() == Routes.Access.SESSION) {
                // whatever the method: the filter answers before routing does
                for (String method : List.of("GET", "POST", "PUT", "DELETE", "PATCH")) {
                    assertEquals(401, status(method, path), method + " " + path);
                }
                checked++;
            } else {
                int status = status(e.method(), path);
                assertTrue(status != 401, e.method() + " " + path + " must not need a session, got " + status);
            }
        }
        assertTrue(checked >= 7, "the route table lists the session routes");
        // paths nobody declared are behind the filter too, so a new route cannot be added unprotected
        for (String path : List.of("/api", "/api/", "/api/venues", "/api/venues/" + uuid, "/api/tasks", "/api/tasks/" + uuid,
                "/api/tables", "/api/admin/venues", "/api/owner/menu", "/api/anything/at/all", "/api/auth", "/api/auth/unknown",
                "/api/auth/logout", "/api/me/extra", "/api/stations/pair", "/api/stations", "/api/venues/" + uuid + "/stations/pair")) {
            for (String method : List.of("GET", "POST", "PUT", "DELETE")) {
                // POST /api/stations/pair is public: the pairing code is its credential (it answers 400 to this body)
                if (path.equals("/api/stations/pair") && method.equals("POST")) continue;
                assertEquals(401, status(method, path), method + " " + path);
            }
        }
        // and the bearer-only login endpoints do not accept GET
        assertTrue(status("GET", "/api/auth/owner") != 200);
    }

    int status(String method, String path) throws Exception {
        HttpRequest.BodyPublisher body = method.equals("GET") || method.equals("DELETE")
                ? HttpRequest.BodyPublishers.noBody()
                : HttpRequest.BodyPublishers.ofString("{}");
        HttpRequest req = HttpRequest.newBuilder(URI.create(h.base + path)).method(method, body).build();
        return h.http.send(req, HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    // ---- audit ----

    @Test
    void loginsLogoutsAndOverridesLeaveAuditRows() throws Exception {
        assertEquals(401, owner(DRITA_EMAIL, "wrong-password").status());
        String owner = tokenOf(owner(DRITA_EMAIL, DRITA_PASSWORD));
        assertEquals(401, staff(STAFF_CODE, "0000").status());
        String waiter = tokenOf(staff(STAFF_CODE, "1234"));
        assertEquals(200, h.post(owner, "/api/tables/" + tableId(7) + "/state", "{\"state\":\"free\"}").status());
        assertEquals(204, h.post(waiter, "/api/auth/logout", "").status());

        assertEquals(List.of("login.failure", "login.success", "login.failure", "login.success", "table.override", "logout"),
                h.strings("select action from audit_log order by id"));

        // who, what, venue and details
        assertEquals(List.of("owner", "staff"), h.strings("select details->>'method' from audit_log"
                + " where action = 'login.failure' order by id"));
        assertEquals("bad_password", h.strings("select details->>'reason' from audit_log"
                + " where action = 'login.failure' order by id").get(0));
        assertEquals("email:" + DRITA_EMAIL, h.strings("select details->>'subject' from audit_log order by id").get(0));
        assertEquals("bad_pin", h.strings("select details->>'reason' from audit_log"
                + " where action = 'login.failure' order by id").get(1));
        assertEquals(VENUE, h.strings("select venue_id::text from audit_log where action = 'login.failure'"
                + " and details->>'method' = 'staff'").get(0));
        assertEquals(DRITA, h.strings("select actor_user_id::text from audit_log where action = 'login.success'"
                + " and details->>'method' = 'owner'").get(0));
        assertEquals(Harness.ARTA, h.strings("select actor_user_id::text from audit_log where action = 'login.success'"
                + " and details->>'method' = 'staff'").get(0));
        assertEquals(VENUE, h.strings("select venue_id::text from audit_log where action = 'login.success'"
                + " and details->>'method' = 'staff'").get(0));
        assertEquals(DRITA + "|" + VENUE + "|needs_clearing->free", h.strings(
                "select actor_user_id || '|' || venue_id || '|' || (details->>'from') || '->' || (details->>'to')"
                        + " from audit_log where action = 'table.override'").get(0));
        assertEquals(Harness.ARTA, h.strings("select actor_user_id::text from audit_log where action = 'logout'").get(0));
        // secrets never reach the log
        assertEquals(0, h.count("select count(*) from audit_log where details::text ilike '%wrong-password%'"
                + " or details->>'password' is not null or details->>'pin' is not null or details->>'token' is not null"));
    }

    @Test
    void lockedAttemptsAreAuditedToo() throws Exception {
        for (int i = 0; i < 5; i++) owner(DRITA_EMAIL, "wrong");
        assertEquals(429, owner(DRITA_EMAIL, DRITA_PASSWORD).status());
        assertEquals(5, h.count("select count(*) from audit_log where action = 'login.failure'"));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'login.locked'"));
        assertEquals(0, h.count("select count(*) from audit_log where action = 'login.success'"));
    }

    @Test
    void aPinSharedByTwoMembersOfAVenueIsRefusedNotGuessed() throws Exception {
        h.update("update staff_pin set pin_hash = (select pin_hash from staff_pin p join membership m on m.id = p.membership_id"
                + " where m.user_id = ?::uuid) where membership_id = (select id from membership where user_id = ?::uuid)",
                Harness.ARTA, Harness.BLERIM);
        assertEquals(401, staff(STAFF_CODE, "1234").status());
        assertEquals("ambiguous_pin", h.strings("select details->>'reason' from audit_log"
                + " where action = 'login.failure' order by id desc limit 1").get(0));
    }

    @Test
    void staffLoginCostsTheSameWhetherOrNotTheVenueCodeExists() throws Exception {
        staff(STAFF_CODE, "0000"); // warm up the JIT
        long[] known = new long[4];
        long[] unknown = new long[4];
        for (int i = 0; i < 4; i++) {
            long t0 = System.nanoTime();
            assertEquals(401, staff(STAFF_CODE, "000" + (i + 1)).status());
            known[i] = System.nanoTime() - t0;
            t0 = System.nanoTime();
            assertEquals(401, staff("GHOST" + i, "0001").status());
            unknown[i] = System.nanoTime() - t0;
        }
        java.util.Arrays.sort(known);
        java.util.Arrays.sort(unknown);
        // both do the same fixed number of PBKDF2 runs; before, a known code cost one per PIN row and an unknown one a single run
        double ratio = (double) unknown[2] / known[2];
        assertTrue(ratio > 0.7 && ratio < 1.4, "unknown/known median ratio " + ratio);
    }
}
