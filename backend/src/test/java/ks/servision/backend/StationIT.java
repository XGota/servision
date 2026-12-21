package ks.servision.backend;

import static ks.servision.backend.Harness.OTHER_VENUE;
import static ks.servision.backend.Harness.VENUE;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Base64;
import java.util.HexFormat;
import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Station pairing: codes (single use, 15 minutes), the station token, last seen, listing and revoking. */
class StationIT {
    static final String CODES = "/api/venues/" + VENUE + "/stations/pairing-codes";
    static final String STATIONS = "/api/venues/" + VENUE + "/stations";

    Harness h;
    TestClock clock;

    @BeforeEach
    void start() throws Exception {
        clock = new TestClock();
        // a short heartbeat so the test can watch an open socket keep its station alive
        h = Harness.start(Settings.withoutEscalation().withAuth(
                AuthSettings.forTests().withClock(clock).withStationHeartbeat(Duration.ofMillis(200))));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    static byte[] der() throws Exception {
        KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
        g.initialize(256);
        return g.generateKeyPair().getPublic().getEncoded();
    }

    static String pem(byte[] der) {
        return "-----BEGIN PUBLIC KEY-----\n" + Base64.getMimeEncoder(64, "\n".getBytes()).encodeToString(der)
                + "\n-----END PUBLIC KEY-----\n";
    }

    static String pairBody(String code, String pem, String name) {
        return Json.MAPPER.createObjectNode().put("code", code).put("publicKeyPem", pem).put("name", name).toString();
    }

    String newCode() throws Exception {
        Resp r = h.post(h.owner(), CODES, "");
        assertEquals(201, r.status(), String.valueOf(r.body()));
        return r.body().get("code").asText();
    }

    /** Creates a code as the venue's owner and pairs a station with a fresh key. */
    static JsonNode pair(Harness h, String name) throws Exception {
        Resp code = h.post(h.owner(), CODES, "");
        Resp r = h.post("/api/stations/pair", pairBody(code.body().get("code").asText(), pem(der()), name));
        assertEquals(201, r.status(), String.valueOf(r.body()));
        return r.body();
    }

    @Test
    void ownerCreatesAnEightCharacterCodeValidForFifteenMinutes() throws Exception {
        Resp r = h.post(h.owner(), CODES, "");
        assertEquals(201, r.status());
        String code = r.body().get("code").asText();
        assertTrue(code.matches("[2-9A-HJKMNP-Z]{8}"), "no 0, O, 1, I or L: " + code);
        assertEquals("2026-10-31T12:15:00Z", r.body().get("expiresAt").asText());
        assertNotEquals(code, newCode());
        // only a hash is stored
        assertEquals(0, h.count("select count(*) from station_pairing where encode(code_hash, 'escape') like '%' || ? || '%'", code));
        assertEquals(2, h.count("select count(*) from station_pairing where venue_id = ?::uuid", VENUE));
        assertEquals(2, h.count("select count(*) from audit_log where action = 'station.pairing_code'"));
    }

    @Test
    void pairingReturnsATokenAndStoresNameFingerprintAndLastSeen() throws Exception {
        byte[] der = der();
        Resp r = h.post("/api/stations/pair", pairBody(newCode(), pem(der), "Bar station"));
        assertEquals(201, r.status());
        String token = r.body().get("token").asText();
        assertTrue(token.matches("[A-Za-z0-9_-]{43}"));
        String fingerprint = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(der));
        assertEquals(fingerprint, r.body().get("publicKeyFingerprint").asText());
        assertEquals(VENUE, r.body().get("venueId").asText());
        assertEquals("Bar station", h.strings("select name from station").get(0));
        assertEquals(fingerprint, h.strings("select public_key_fingerprint from station").get(0));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'station.paired' and venue_id = ?::uuid", VENUE));

        Resp me = h.get(token, "/api/me");
        assertEquals("station", me.body().at("/session/kind").asText());
        assertEquals(VENUE, me.body().at("/session/venueId").asText());
        // it can open its venue's socket and nothing else
        try (WsClient ws = WsClient.authed(h.base, VENUE, token)) {
            assertEquals(201, h.post("/api/guest/liria-t1/call", "").status());
            ws.await(WsClient.type("task.upserted"));
        }
        // read access to its own venue's floor, nothing else
        assertEquals(200, h.get(token, "/api/venues/" + VENUE + "/tables").status());
        assertEquals(403, h.get(token, STATIONS).status());
        assertEquals(403, h.post(token, CODES, "").status());
        assertEquals("station.paired", h.strings("select action from audit_log where action = 'station.paired'").get(0));

        // the owner sees it
        JsonNode list = h.get(h.owner(), STATIONS).body();
        assertEquals(1, list.size());
        assertEquals("Bar station", list.get(0).get("name").asText());
        assertEquals(fingerprint, list.get(0).get("publicKeyFingerprint").asText());
        assertEquals("online", list.get(0).get("status").asText());
        assertTrue(!list.toString().contains("PUBLIC KEY"), "the key itself is not echoed");
    }

    @Test
    void aCodeWorksOnceAndOnlyWithinFifteenMinutes() throws Exception {
        String code = newCode();
        String pem = pem(der());
        assertEquals(201, h.post("/api/stations/pair", pairBody(code, pem, "A")).status());
        Resp reused = h.post("/api/stations/pair", pairBody(code, pem, "B"));
        assertEquals(404, reused.status());
        assertEquals("invalid_code", reused.body().get("error").asText());
        assertEquals(1, h.count("select count(*) from station"));

        String late = newCode();
        clock.advance(Duration.ofMinutes(15).plusSeconds(1));
        assertEquals(404, h.post("/api/stations/pair", pairBody(late, pem, "C")).status(), "expired");
        String lastMinute = newCode();
        clock.advance(Duration.ofMinutes(14));
        assertEquals(201, h.post("/api/stations/pair", pairBody(lastMinute, pem, "D")).status());
        // made-up codes, codes with the wrong alphabet, and lower case with a dash (accepted: typed by hand)
        assertEquals(404, h.post("/api/stations/pair", pairBody("ABCDEFGH", pem, "E")).status());
        assertEquals(404, h.post("/api/stations/pair", pairBody("0O1IL000", pem, "E")).status());
        String typed = newCode();
        assertEquals(201, h.post("/api/stations/pair", pairBody(typed.substring(0, 4).toLowerCase() + "-" + typed.substring(4), pem, "F")).status());
    }

    @Test
    void aBadKeyOrNameDoesNotSpendTheCode() throws Exception {
        String code = newCode();
        assertEquals("invalid_public_key", h.post("/api/stations/pair", pairBody(code, "nope", "A")).body().get("error").asText());
        assertEquals(422, h.post("/api/stations/pair", pairBody(code, "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----", "A")).status());
        assertEquals("invalid_name", h.post("/api/stations/pair", pairBody(code, pem(der()), "  ")).body().get("error").asText());
        assertEquals(400, h.post("/api/stations/pair", "{\"code\":\"" + code + "\"}").status());
        assertEquals(400, h.post("/api/stations/pair", "oops").status());
        assertEquals(201, h.post("/api/stations/pair", pairBody(code, pem(der()), "A")).status(), "still unused");
    }

    @Test
    void pairingAttemptsAreRateLimitedPerAddress() throws Exception {
        for (int i = 0; i < Server.PAIR_ATTEMPTS_PER_MINUTE; i++) {
            assertEquals(404, h.post("/api/stations/pair", pairBody("ABCDEFGH", pem(der()), "A")).status());
        }
        Resp limited = h.post("/api/stations/pair", pairBody("ABCDEFGH", pem(der()), "A"));
        assertEquals(429, limited.status());
        assertTrue(limited.raw().headers().firstValue("Retry-After").isPresent());
    }

    // ---- permissions ----

    @Test
    void onlyTheVenuesOwnerCreatesCodesAndRevokes() throws Exception {
        String manager = h.manager("4321");
        String other = h.otherOwner();
        JsonNode station = pair(h, "Bar");
        String revoke = STATIONS + "/" + station.get("stationId").asText() + "/revoke";
        for (String t : new String[] {manager, h.arta(), other}) {
            assertEquals(403, h.post(t, CODES, "").status());
            assertEquals(403, h.post(t, revoke, "").status());
        }
        assertEquals(200, h.get(manager, STATIONS).status(), "a manager may look");
        assertEquals(403, h.get(h.arta(), STATIONS).status());
        assertEquals(403, h.get(other, STATIONS).status());
        // the other venue's owner creates codes for their own venue only
        String otherCode = h.post(other, "/api/venues/" + OTHER_VENUE + "/stations/pairing-codes", "").body().get("code").asText();
        Resp paired = h.post("/api/stations/pair", pairBody(otherCode, pem(der()), "Other bar"));
        assertEquals(OTHER_VENUE, paired.body().get("venueId").asText());
        // a station of one venue gets no events of the other
        try (WsClient ws = WsClient.connect(h.base, "/ws/venues/" + VENUE)) {
            ws.send("{\"type\":\"auth\",\"token\":\"" + paired.body().get("token").asText() + "\"}");
            assertEquals("unauthorized", ws.await(WsClient.type("auth.failed")).get("reason").asText());
        }
        // and one venue's owner cannot revoke the other's station through their own venue's path
        String foreign = paired.body().get("stationId").asText();
        assertEquals(404, h.post(h.owner(), STATIONS + "/" + foreign + "/revoke", "").status());
        assertEquals(1, h.count("select count(*) from session where kind = 'station' and venue_id = ?::uuid and revoked_at is null", OTHER_VENUE));
    }

    // ---- last seen ----

    @Test
    void anOpenSocketKeepsItsStationSeen() throws Exception {
        String token = pair(h, "Bar").get("token").asText();
        try (WsClient ws = WsClient.authed(h.base, VENUE, token)) {
            clock.advance(Duration.ofMinutes(10)); // no HTTP request from the station for ten minutes
            Harness.await("heartbeat", 5000, () -> {
                try {
                    return h.get(h.owner(), "/api/venues/" + VENUE + "/alerts").body().get("stations").isEmpty();
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            assertEquals("online", h.get(h.owner(), STATIONS).body().get(0).get("status").asText());
        }
    }

    @Test
    void lastSeenMovesOnAuthenticatedRequestsAndStaleStationsAreFlagged() throws Exception {
        String token = pair(h, "Bar").get("token").asText();
        clock.advance(Duration.ofMinutes(6));
        assertEquals("stale", h.get(h.owner(), STATIONS).body().get(0).get("status").asText());
        assertEquals(200, h.get(token, "/api/me").status());
        JsonNode s = h.get(h.owner(), STATIONS).body().get(0);
        assertEquals("online", s.get("status").asText());
        assertEquals("2026-10-31T12:06:00Z", s.get("lastSeen").asText());
    }

    // ---- revoke ----

    @Test
    void aStationReadsTablesAndTasksOfItsVenueAndMeShowsTheVenueName() throws Exception {
        JsonNode station = pair(h, "Bar");
        String token = station.get("token").asText();
        Resp me = h.get(token, "/api/me");
        assertEquals("Kafe Liria", me.body().at("/station/venueName").asText());
        assertEquals(VENUE, me.body().at("/station/venueId").asText());
        assertEquals("Bar", me.body().at("/station/name").asText());
        assertEquals(station.get("stationId").asText(), me.body().at("/station/id").asText());
        assertEquals(0, me.body().get("memberships").size(), "no membership semantics");
        assertTrue(h.get(h.owner(), "/api/me").body().get("station").isNull());

        // the same answers a member gets
        Resp tables = h.get(token, "/api/venues/" + VENUE + "/tables");
        assertEquals(200, tables.status());
        assertEquals(h.get(h.owner(), "/api/venues/" + VENUE + "/tables").body(), tables.body());
        assertTrue(tables.body().size() > 0);
        assertEquals(201, h.post("/api/guest/liria-t1/call", "").status());
        String tasksPath = "/api/venues/" + VENUE + "/tasks?status=open,accepted";
        Resp tasks = h.get(token, tasksPath);
        assertEquals(200, tasks.status());
        assertEquals(h.get(h.arta(), tasksPath).body(), tasks.body());
        assertTrue(tasks.body().size() > 0);
        assertEquals(400, h.get(token, "/api/venues/" + VENUE + "/tasks?status=nope").status());

        // not another venue's, and no writes
        h.otherOwner();
        assertEquals(403, h.get(token, "/api/venues/" + OTHER_VENUE + "/tables").status());
        assertEquals(403, h.get(token, "/api/venues/" + OTHER_VENUE + "/tasks").status());
        String taskId = tasks.body().get(0).get("id").asText();
        assertEquals(403, h.post(token, "/api/tasks/" + taskId + "/accept", "").status());
        assertEquals(403, h.post(token, "/api/tasks/" + taskId + "/done", "").status());
        assertEquals(403, h.post(token, "/api/tables/" + tables.body().get(0).get("id").asText() + "/state", "{\"state\":\"free\"}").status());

        // revoked: 401 everywhere, tables and tasks included
        assertEquals(200, h.post(h.owner(), STATIONS + "/" + station.get("stationId").asText() + "/revoke", "").status());
        assertEquals(401, h.get(token, "/api/me").status());
        assertEquals(401, h.get(token, "/api/venues/" + VENUE + "/tables").status());
        assertEquals(401, h.get(token, tasksPath).status());
    }

    @Test
    void revokingEndsTheStationSessionAndClosesItsSocket() throws Exception {
        JsonNode station = pair(h, "Bar");
        String token = station.get("token").asText();
        String id = station.get("stationId").asText();
        try (WsClient ws = WsClient.authed(h.base, VENUE, token); WsClient staff = WsClient.authed(h.base, VENUE, h.arta())) {
            Resp r = h.post(h.owner(), STATIONS + "/" + id + "/revoke", "");
            assertEquals(200, r.status());
            assertEquals("revoked", r.body().get("status").asText());
            assertEquals("revoked", ws.await(WsClient.type("auth.ended")).get("reason").asText());
            ws.awaitClosed();
            assertEquals(0, staff.messages.stream().filter(m -> m.path("type").asText().equals("auth.ended")).count());
        }
        assertEquals(401, h.get(token, "/api/me").status());
        try (WsClient again = WsClient.connect(h.base, "/ws/venues/" + VENUE)) {
            again.send("{\"type\":\"auth\",\"token\":\"" + token + "\"}");
            assertEquals("unauthorized", again.await(WsClient.type("auth.failed")).get("reason").asText());
        }
        assertEquals("revoked", h.get(h.owner(), STATIONS).body().get(0).get("status").asText());
        assertEquals(0, h.get(h.owner(), "/api/venues/" + VENUE + "/alerts").body().get("stations").size(), "a revoked station is not an alert");
        assertEquals(404, h.post(h.owner(), STATIONS + "/00000000-0000-4000-8000-0000000009aa/revoke", "").status());
        assertEquals(1, h.count("select count(*) from audit_log where action = 'station.revoke'"));
    }
}
