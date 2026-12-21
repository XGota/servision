package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** First-message WebSocket auth: no message or a bad one closes the socket, a good one gets this venue's events only. */
class WebSocketAuthIT {
    static final String OTHER_VENUE = "00000000-0000-4000-8000-0000000000a1";

    Harness h;
    TestClock clock;

    @BeforeEach
    void start() throws Exception {
        clock = new TestClock();
        AuthSettings auth = AuthSettings.forTests().withClock(clock).withWsAuthTimeout(Duration.ofMillis(400));
        h = Harness.start(Settings.withoutEscalation().withAuth(auth));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    WsClient raw(String venue) throws Exception {
        return WsClient.connect(h.base, "/ws/venues/" + venue);
    }

    String auth(String token) {
        return "{\"type\":\"auth\",\"token\":\"" + token + "\"}";
    }

    void assertRejected(WsClient ws, String reason) throws Exception {
        JsonNode failed = ws.await(WsClient.type("auth.failed"));
        assertEquals(reason, failed.get("reason").asText());
        ws.awaitClosed();
        assertNotNull(ws.closeCode);
    }

    /** A venue with its own owner, one table and a QR token, so it can produce events of its own. */
    String otherVenueOwner() throws Exception {
        h.update("insert into venue (id, name, staff_code) values (?::uuid, 'Other Bar', 'OTHER')", OTHER_VENUE);
        h.update("insert into area (id, venue_id, name) values ('00000000-0000-4000-8000-0000000000a2', ?::uuid, 'Main')", OTHER_VENUE);
        h.update("insert into dining_table (id, venue_id, area_id, label, seats, qr_token) values"
                + " ('00000000-0000-4000-8000-0000000000a3', ?::uuid, '00000000-0000-4000-8000-0000000000a2', 'X1', 2, 'other-x1')",
                OTHER_VENUE);
        h.update("insert into app_user (id, email, display_name, password_hash) values"
                + " ('00000000-0000-4000-8000-0000000000b1', 'other@owner.test', 'Other', ?)", Passwords.hash("other-pw"));
        h.update("insert into membership (user_id, venue_id, role) values"
                + " ('00000000-0000-4000-8000-0000000000b1', ?::uuid, 'owner')", OTHER_VENUE);
        var r = h.post("/api/auth/owner", Harness.ownerBody("other@owner.test", "other-pw"));
        assertEquals(200, r.status());
        return r.body().get("token").asText();
    }

    @Test
    void noFirstMessageClosesTheSocketAfterTheTimeout() throws Exception {
        try (WsClient ws = raw(VENUE)) {
            assertRejected(ws, "timeout");
        }
    }

    @Test
    void nothingIsDeliveredBeforeAuthentication() throws Exception {
        try (WsClient ws = raw(VENUE)) {
            assertEquals(201, h.post("/api/guest/" + token(1) + "/call", "").status());
            JsonNode first = ws.messages.poll(2, TimeUnit.SECONDS);
            assertEquals("auth.failed", first.get("type").asText(), "the timeout, not the call, is the first thing it hears");
            assertNull(ws.messages.poll(300, TimeUnit.MILLISECONDS));
        }
    }

    @Test
    void badTokensAndBadMessagesAreRejected() throws Exception {
        String valid = h.owner();
        String[][] cases = {
            {auth("A".repeat(43)), "unauthorized"},
            {auth("short"), "unauthorized"},
            {"not json", "invalid_message"},
            {"{\"type\":\"subscribe\",\"token\":\"" + valid + "\"}", "invalid_message"},
            {"{\"type\":\"auth\"}", "invalid_message"},
            {"{\"type\":\"auth\",\"token\":42}", "invalid_message"},
        };
        for (String[] c : cases) {
            try (WsClient ws = raw(VENUE)) {
                ws.send(c[0]);
                assertRejected(ws, c[1]);
            }
        }
    }

    @Test
    void aTokenInTheUrlIsNotAnAuthentication() throws Exception {
        try (WsClient ws = WsClient.connect(h.base, "/ws/venues/" + VENUE + "?token=" + h.owner())) {
            assertRejected(ws, "timeout");
        }
    }

    @Test
    void aValidTokenReceivesTheVenuesEvents() throws Exception {
        try (WsClient ws = raw(VENUE)) {
            ws.send(auth(h.owner()));
            JsonNode ok = ws.await(WsClient.type("auth.ok"));
            assertEquals(VENUE, ok.get("venueId").asText());
            h.post("/api/guest/" + token(1) + "/call", "");
            assertEquals("T1", ws.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
        }
    }

    @Test
    void aWaitersStaffSessionMaySubscribeToItsVenue() throws Exception {
        try (WsClient ws = WsClient.authed(h.base, VENUE, h.arta())) {
            h.post("/api/guest/" + token(2) + "/call", "");
            assertEquals("T2", ws.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
        }
    }

    @Test
    void anotherVenuesTokenIsRejectedAndItsOwnVenuesEventsStayApart() throws Exception {
        String other = otherVenueOwner();
        try (WsClient ws = raw(VENUE)) {
            ws.send(auth(other));
            assertRejected(ws, "unauthorized");
        }
        // the other owner on their own venue's socket hears their venue's events and none of Liria's
        try (WsClient theirs = WsClient.authed(h.base, OTHER_VENUE, other);
                WsClient ours = WsClient.authed(h.base, VENUE, h.owner())) {
            assertEquals(201, h.post("/api/guest/" + token(3) + "/call", "").status());
            assertEquals("T3", ours.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
            assertEquals(201, h.post("/api/guest/other-x1/call", "").status());
            JsonNode first = theirs.messages.poll(5, TimeUnit.SECONDS);
            assertNotNull(first);
            assertEquals("X1", first.get("task").get("tableName").asText(), "T3's event never reached the other venue");
            assertEquals(OTHER_VENUE, first.get("task").get("venueId").asText());
        }
    }

    @Test
    void aStationSessionMaySubscribeToItsOwnVenueOnly() throws Exception {
        String station = h.auth.issueSession(null, "station", UUID.fromString(VENUE), false, Duration.ofDays(365));
        try (WsClient ws = WsClient.authed(h.base, VENUE, station)) {
            h.post("/api/guest/" + token(4) + "/call", "");
            assertEquals("T4", ws.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
        }
        otherVenueOwner();
        try (WsClient ws = raw(OTHER_VENUE)) {
            ws.send(auth(station));
            assertRejected(ws, "unauthorized");
        }
    }

    @Test
    void anUnknownVenueGivesNoHintsEither() throws Exception {
        try (WsClient ws = raw("00000000-0000-4000-8000-0000000000ff")) {
            ws.send(auth(h.owner()));
            assertRejected(ws, "unauthorized");
        }
    }

    @Test
    void expiredAndRevokedSessionsCannotConnect() throws Exception {
        String expiring = h.owner();
        String revoked = tokenOfNewOwnerSession();
        assertEquals(204, h.post(revoked, "/api/auth/logout", "").status());
        try (WsClient ws = raw(VENUE)) {
            ws.send(auth(revoked));
            assertRejected(ws, "unauthorized");
        }
        clock.advance(Duration.ofDays(31));
        try (WsClient ws = raw(VENUE)) {
            ws.send(auth(expiring));
            assertRejected(ws, "unauthorized");
        }
    }

    @Test
    void loggingOutClosesTheSessionsOpenSockets() throws Exception {
        String session = tokenOfNewOwnerSession();
        try (WsClient ws = WsClient.authed(h.base, VENUE, session);
                WsClient bystander = WsClient.authed(h.base, VENUE, h.owner())) {
            assertEquals(204, h.post(session, "/api/auth/logout", "").status());
            JsonNode ended = ws.await(WsClient.type("auth.ended"));
            assertEquals("logout", ended.get("reason").asText());
            ws.awaitClosed();
            // another session's socket is untouched
            h.post("/api/guest/" + token(5) + "/call", "");
            assertEquals("T5", bystander.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
        }
    }

    @Test
    void messagesAfterAuthenticationAreIgnored() throws Exception {
        try (WsClient ws = WsClient.authed(h.base, VENUE, h.owner())) {
            ws.send(auth(h.arta()));
            ws.send("whatever");
            h.post("/api/guest/" + token(6) + "/call", "");
            JsonNode next = ws.await(WsClient.type("task.upserted"));
            assertTrue(next.get("task").get("tableName").asText().equals("T6"));
        }
    }

    String tokenOfNewOwnerSession() throws Exception {
        var r = h.post("/api/auth/owner", Harness.ownerBody(Harness.DRITA_EMAIL, Harness.DRITA_PASSWORD));
        assertEquals(200, r.status());
        return r.body().get("token").asText();
    }

    /** Children of /system/Materializers: one supervisor per materializer ever created and not shut down. */
    int materializerSupervisors() throws Exception {
        var classic = org.apache.pekko.actor.typed.javadsl.Adapter.toClassic(h.server.system());
        var ref = classic.actorSelection("/system/Materializers")
                .resolveOne(java.time.Duration.ofSeconds(5)).toCompletableFuture().get(5, TimeUnit.SECONDS);
        var cell = ((org.apache.pekko.actor.ActorRefWithCell) ref).underlying();
        return cell.childrenRefs().children().size();
    }

    @Test
    void unauthenticatedSocketsDoNotLeakMaterializers() throws Exception {
        int before = materializerSupervisors();
        for (int i = 0; i < 200; i++) {
            try (WsClient ws = raw(UUID.randomUUID().toString())) {
                ws.send("x");
                ws.await(WsClient.type("auth.failed"));
            }
        }
        int after = materializerSupervisors();
        assertTrue(after - before < 10, "supervisors grew from " + before + " to " + after + " over 200 sockets");
    }
}
