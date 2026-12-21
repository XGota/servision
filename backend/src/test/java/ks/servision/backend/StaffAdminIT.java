package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.BLERIM;
import static ks.servision.backend.Harness.DRITA;
import static ks.servision.backend.Harness.STAFF_CODE;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.staffBody;
import static ks.servision.backend.Harness.tableId;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Staff list, add, PIN set and reset (unique per venue), disable (sessions and sockets), and sections. */
class StaffAdminIT {
    Harness h;
    String staff = "/api/venues/" + VENUE + "/staff";
    String sections = "/api/venues/" + VENUE + "/sections";

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
    }

    @AfterEach
    void stop() {
        h.close();
    }

    static String newStaff(String name, String role, String pin) {
        return Json.MAPPER.createObjectNode().put("displayName", name).put("role", role).put("pin", pin).toString();
    }

    JsonNode member(Resp list, String id) {
        for (JsonNode m : list.body()) if (m.get("userId").asText().equals(id)) return m;
        throw new AssertionError("no member " + id);
    }

    // ---- list and add ----

    @Test
    void ownerAndManagerListMembersWaitersAndOtherVenuesCannot() throws Exception {
        Resp list = h.get(h.owner(), staff);
        assertEquals(200, list.status());
        assertEquals(3, list.body().size());
        assertEquals("owner", list.body().get(0).get("role").asText());
        assertEquals("Drita", member(list, DRITA).get("displayName").asText());
        assertFalse(member(list, DRITA).get("hasPin").asBoolean());
        assertTrue(member(list, ARTA).get("hasPin").asBoolean());
        assertFalse(list.body().toString().contains("pin_hash") || list.body().toString().contains("pbkdf2"));
        assertEquals(200, h.get(h.manager("4321"), staff).status());
        assertEquals(403, h.get(h.arta(), staff).status());
        assertEquals(403, h.get(h.otherOwner(), staff).status());
    }

    @Test
    void ownerAddsAWaiterWhoCanThenSignInAndTheAuditRowHasNoPin() throws Exception {
        Resp r = h.post(h.owner(), staff, "{\"displayName\":\"Cana\",\"phone\":\"+38349111222\",\"role\":\"waiter\",\"pin\":\"2468\"}");
        assertEquals(201, r.status());
        assertEquals("Cana", r.body().get("displayName").asText());
        assertEquals("+38349111222", r.body().get("phone").asText());
        assertEquals("waiter", r.body().get("role").asText());
        assertTrue(r.body().get("hasPin").asBoolean());
        Resp login = h.post("/api/auth/staff", staffBody(STAFF_CODE, "2468"));
        assertEquals(200, login.status());
        assertEquals(r.body().get("userId").asText(), login.body().at("/user/id").asText());
        assertEquals("waiter", login.body().at("/memberships/0/role").asText());
        String details = h.strings("select details::text from audit_log where action = 'staff.add' and details->>'displayName' = 'Cana'").get(0);
        assertTrue(details.contains("Cana") && !details.contains("2468"), details);
    }

    @Test
    void managersAreAddedByOwnersOnlyAndCannotTouchOwnersOrOtherManagers() throws Exception {
        String owner = h.owner();
        String manager = h.manager("4321");
        // the manager manages waiters
        assertEquals(201, h.post(manager, staff, newStaff("Dea", "waiter", "1357")).status());
        // but a manager cannot add one, nor re-PIN one
        assertEquals(403, h.post(manager, staff, newStaff("Eni", "manager", "9753")).status());
        String managerId = h.strings("select id from app_user where display_name = 'Besa'").get(0);
        assertEquals(403, h.put(manager, staff + "/" + managerId + "/pin", "{\"pin\":\"1111\"}").status());
        assertEquals(403, h.post(manager, staff + "/" + managerId + "/disable", "").status());
        // the owner may
        assertEquals(200, h.put(owner, staff + "/" + managerId + "/pin", "{\"pin\":\"1111\"}").status());
        // nobody changes an owner here
        assertEquals("cannot_modify_owner", h.put(owner, staff + "/" + DRITA + "/pin", "{\"pin\":\"1112\"}").body().get("error").asText());
        assertEquals("cannot_modify_owner", h.post(owner, staff + "/" + DRITA + "/disable", "").body().get("error").asText());
        // the manager signs in with the PIN and holds the manager role
        Resp login = h.post("/api/auth/staff", staffBody(STAFF_CODE, "1111"));
        assertEquals("manager", login.body().at("/memberships/0/role").asText());
    }

    @Test
    void invalidInputAndUnknownMembers() throws Exception {
        String owner = h.owner();
        assertEquals("invalid_pin", h.post(owner, staff, newStaff("X", "waiter", "12")).body().get("error").asText());
        assertEquals("invalid_pin", h.post(owner, staff, newStaff("X", "waiter", "12ab")).body().get("error").asText());
        assertEquals("invalid_role", h.post(owner, staff, newStaff("X", "owner", "1234")).body().get("error").asText());
        assertEquals("invalid_displayName", h.post(owner, staff, newStaff(" ", "waiter", "2468")).body().get("error").asText());
        assertEquals(400, h.post(owner, staff, "oops").status());
        assertEquals(404, h.put(owner, staff + "/00000000-0000-4000-8000-0000000009aa/pin", "{\"pin\":\"2468\"}").status());
        h.otherOwner();
        assertEquals(404, h.put(owner, staff + "/00000000-0000-4000-8000-0000000000b1/pin", "{\"pin\":\"2468\"}").status(),
                "another venue's owner is no member here");
        assertEquals(3, h.count("select count(*) from membership where venue_id = ?::uuid", VENUE));
    }

    // ---- carry-over: a PIN is unique within a venue ----

    @Test
    void aPinAnotherActiveMemberHasIsRefusedAndNothingChanges() throws Exception {
        String owner = h.owner();
        long users = h.count("select count(*) from app_user");
        Resp dup = h.post(owner, staff, newStaff("Cana", "waiter", "1234")); // Arta's
        assertEquals(409, dup.status());
        assertEquals("pin_in_use", dup.body().get("error").asText());
        assertEquals(users, h.count("select count(*) from app_user"), "no member was created");

        String before = h.strings("select pin_hash from staff_pin where membership_id = (select id from membership where user_id = ?::uuid)", BLERIM).get(0);
        Resp reset = h.put(owner, staff + "/" + BLERIM + "/pin", "{\"pin\":\"1234\"}");
        assertEquals(409, reset.status());
        assertEquals("pin_in_use", reset.body().get("error").asText());
        assertEquals(before, h.strings("select pin_hash from staff_pin where membership_id = (select id from membership where user_id = ?::uuid)", BLERIM).get(0));
        assertEquals(200, h.post("/api/auth/staff", staffBody(STAFF_CODE, "5678")).status(), "Blerim's PIN still works");

        // her own PIN again is not a clash with herself; a new one replaces the old
        assertEquals(200, h.put(owner, staff + "/" + BLERIM + "/pin", "{\"pin\":\"5678\"}").status());
        assertEquals(200, h.put(owner, staff + "/" + BLERIM + "/pin", "{\"pin\":\"9999\"}").status());
        assertEquals(401, h.post("/api/auth/staff", staffBody(STAFF_CODE, "5678")).status());
        assertEquals(ARTA, h.post("/api/auth/staff", staffBody(STAFF_CODE, "1234")).body().at("/user/id").asText());
        assertEquals(BLERIM, h.post("/api/auth/staff", staffBody(STAFF_CODE, "9999")).body().at("/user/id").asText());
        assertEquals(2, h.count("select count(*) from audit_log where action = 'staff.pin_set'"));
    }

    @Test
    void aDisabledMembersPinCanBeReusedAndAnotherVenuesPinDoesNotClash() throws Exception {
        String owner = h.owner();
        assertEquals(200, h.post(owner, staff + "/" + ARTA + "/disable", "").status());
        assertEquals(201, h.post(owner, staff, newStaff("Cana", "waiter", "1234")).status());
        // a different venue may use any PIN: same hash input, different venue
        h.otherOwner();
        h.update("insert into app_user (id, display_name) values ('00000000-0000-4000-8000-0000000000b2', 'Ota')");
        h.update("insert into membership (id, user_id, venue_id, role) values ('00000000-0000-4000-8000-0000000000b3',"
                + " '00000000-0000-4000-8000-0000000000b2', ?::uuid, 'waiter')", Harness.OTHER_VENUE);
        h.update("insert into staff_pin (membership_id, pin_hash) values ('00000000-0000-4000-8000-0000000000b3', ?)", Passwords.hash("5678"));
        assertEquals(200, h.put(owner, staff + "/" + BLERIM + "/pin", "{\"pin\":\"5678\"}").status());
    }

    // ---- carry-over: disabling revokes sessions and closes sockets ----

    @Test
    void disablingAWaiterRevokesTheirSessionsAndClosesTheirSockets() throws Exception {
        String owner = h.owner();
        String arta = h.arta();
        try (WsClient ws = WsClient.authed(h.base, VENUE, arta);
                WsClient other = WsClient.authed(h.base, VENUE, h.blerim())) {
            Resp r = h.post(owner, staff + "/" + ARTA + "/disable", "");
            assertEquals(200, r.status());
            assertTrue(r.body().get("disabled").asBoolean());
            JsonNode ended = ws.await(WsClient.type("auth.ended"));
            assertEquals("revoked", ended.get("reason").asText());
            ws.awaitClosed();
            assertEquals(0, other.messages.stream().filter(m -> m.path("type").asText().equals("auth.ended")).count(),
                    "other members' sockets stay open");
            assertEquals(1, h.count("select count(*) from session where user_id = ?::uuid and revoked_at is null", BLERIM));
        }
        assertEquals(401, h.get(arta, "/api/me").status());
        assertEquals(401, h.post("/api/auth/staff", staffBody(STAFF_CODE, "1234")).status());
        assertEquals(0, h.count("select count(*) from session where user_id = ?::uuid and revoked_at is null", ARTA));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'staff.disable' and venue_id = ?::uuid", VENUE));
        assertTrue(member(h.get(owner, staff), ARTA).get("disabled").asBoolean());
        // her sections are free again
        assertEquals(0, h.count("select count(*) from section where user_id = ?::uuid", ARTA));
        // idempotent
        assertEquals(200, h.post(owner, staff + "/" + ARTA + "/disable", "").status());
        assertEquals(1, h.count("select count(*) from audit_log where action = 'staff.disable'"));
    }

    @Test
    void disablingAUserWithOtherVenuesKeepsThoseSessionsButCutsThisVenue() throws Exception {
        String owner = h.owner();
        // a manager who signs in with e-mail and also belongs to a second venue
        String other = h.otherOwner();
        h.update("insert into app_user (id, email, display_name, password_hash) values ('00000000-0000-4000-8000-0000000000c1',"
                + " 'both@x.test', 'Both', ?)", Passwords.hash("both-password"));
        h.update("insert into membership (user_id, venue_id, role) values ('00000000-0000-4000-8000-0000000000c1', ?::uuid, 'manager'),"
                + " ('00000000-0000-4000-8000-0000000000c1', ?::uuid, 'manager')", VENUE, Harness.OTHER_VENUE);
        String both = h.post("/api/auth/owner", Harness.ownerBody("both@x.test", "both-password")).body().get("token").asText();
        assertEquals(200, h.get(both, "/api/venues/" + VENUE + "/staff").status());
        try (WsClient ws = WsClient.authed(h.base, VENUE, both); WsClient elsewhere = WsClient.authed(h.base, Harness.OTHER_VENUE, both)) {
            assertEquals(200, h.post(owner, staff + "/00000000-0000-4000-8000-0000000000c1/disable", "").status());
            assertEquals("revoked", ws.await(WsClient.type("auth.ended")).get("reason").asText());
            assertEquals(0, elsewhere.messages.stream().filter(m -> m.path("type").asText().equals("auth.ended")).count());
        }
        assertEquals(403, h.get(both, "/api/venues/" + VENUE + "/staff").status());
        Resp me = h.get(both, "/api/me");
        assertEquals(200, me.status(), "the session lives on for the other venue");
        assertEquals(1, me.body().get("memberships").size());
        assertEquals(Harness.OTHER_VENUE, me.body().at("/memberships/0/venueId").asText());
        assertEquals(200, h.get(both, "/api/venues/" + Harness.OTHER_VENUE + "/tables").status());
        // with no active membership left, every session of the user ends
        assertEquals(200, h.post(other, "/api/venues/" + Harness.OTHER_VENUE + "/staff/00000000-0000-4000-8000-0000000000c1/disable", "").status());
        assertEquals(401, h.get(both, "/api/me").status());
    }

    // ---- sections ----

    @Test
    void sectionsAreListedAndExposedOnMe() throws Exception {
        Resp list = h.get(h.arta(), sections);
        assertEquals(200, list.status());
        assertEquals(2, list.body().size());
        assertEquals("Salla", list.body().get(0).get("name").asText());
        assertEquals(5, list.body().get(0).get("tableIds").size());
        assertEquals(ARTA, list.body().get(0).get("userId").asText());

        Resp me = h.get(h.arta(), "/api/me");
        assertEquals(1, me.body().get("sections").size(), "only her own sections");
        assertEquals("Salla", me.body().at("/sections/0/name").asText());
        assertEquals(VENUE, me.body().at("/sections/0/venueId").asText());
        assertEquals(tableId(1), me.body().at("/sections/0/tableIds/0").asText());
        // a login answers with them too
        assertEquals("Terasa", h.post("/api/auth/staff", staffBody(STAFF_CODE, "5678")).body().at("/sections/0/name").asText());
        assertEquals(0, h.get(h.owner(), "/api/me").body().get("sections").size());
    }

    @Test
    void ownersAndManagersAssignTablesToWaiters() throws Exception {
        String owner = h.owner();
        Resp created = h.post(owner, sections, "{\"name\":\"VIP\",\"userId\":\"" + BLERIM + "\",\"tableIds\":[\""
                + tableId(1) + "\",\"" + tableId(2) + "\"]}");
        assertEquals(201, created.status());
        assertEquals("Blerim", created.body().get("userName").asText());
        assertEquals(2, created.body().get("tableIds").size());
        String id = created.body().get("id").asText();
        assertEquals(2, h.get(h.blerim(), "/api/me").body().get("sections").size());

        assertEquals(409, h.post(owner, sections, "{\"name\":\"VIP\"}").status());
        assertEquals("invalid_tableIds", h.post(owner, sections, "{\"name\":\"B\",\"tableIds\":[\"" + tableId(1) + "\",\"00000000-0000-4000-8000-0000000009aa\"]}").body().get("error").asText());
        String otherOwner = h.otherOwner();
        assertEquals("invalid_tableIds", h.post(owner, sections, "{\"name\":\"B\",\"tableIds\":[\"00000000-0000-4000-8000-0000000000a3\"]}").body().get("error").asText());
        assertEquals("invalid_userId", h.post(owner, sections, "{\"name\":\"B\",\"userId\":\"00000000-0000-4000-8000-0000000000b1\"}").body().get("error").asText());

        Resp upd = h.put(h.manager("4321"), sections + "/" + id, "{\"tableIds\":[\"" + tableId(3) + "\"],\"userId\":null}");
        assertEquals(200, upd.status());
        assertEquals(1, upd.body().get("tableIds").size());
        assertTrue(upd.body().get("userId").isNull());
        assertEquals(1, h.get(h.blerim(), "/api/me").body().get("sections").size(), "unassigned: gone from her /api/me");

        assertEquals(403, h.post(h.arta(), sections, "{\"name\":\"Z\"}").status());
        assertEquals(403, h.put(h.arta(), sections + "/" + id, "{}").status());
        assertEquals(403, h.delete(h.arta(), sections + "/" + id).status());
        assertEquals(403, h.post(otherOwner, sections, "{\"name\":\"Z\"}").status());
        assertEquals(204, h.delete(owner, sections + "/" + id).status());
        assertEquals(404, h.delete(owner, sections + "/" + id).status());
        assertEquals(java.util.List.of("section.create", "section.update", "section.delete"),
                h.strings("select action from audit_log where action like 'section.%' order by id"));
    }
}
