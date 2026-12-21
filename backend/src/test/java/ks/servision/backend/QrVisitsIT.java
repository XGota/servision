package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * A printed QR code never changes, so a photo of it could seat a table and page the waiters all day: a table takes
 * three guest-started visits per rolling hour, and the owner's Alerts say which code to rotate.
 */
class QrVisitsIT {
    Harness h;
    /** The guest rate limit is 5 actions a minute per token: each guest action here is a minute after the last. */
    final Harness.TestClock clock = new Harness.TestClock();
    String alerts = "/api/venues/" + VENUE + "/alerts";

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation().withRateLimitClock(clock));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    Resp guest(String path, String body) throws Exception {
        clock.advance(java.time.Duration.ofMinutes(1));
        return h.post("/api/guest/" + path, body);
    }

    /** A guest call seats the table when it is free. */
    Resp scan(String token) throws Exception {
        return guest(token + "/call", "");
    }

    void staffFrees(int table) throws Exception {
        assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(table) + "/state", "{\"state\":\"free\"}").status());
    }

    void threeVisits() throws Exception {
        for (int i = 0; i < 3; i++) {
            assertEquals(201, scan(token(1)).status(), "visit " + (i + 1));
            staffFrees(1);
        }
    }

    @Test
    void theFourthGuestStartedVisitInAnHourIsRefusedAndAlerted() throws Exception {
        assertEquals(0, h.get(h.owner(), alerts).body().get("qrMisuse").size());
        threeVisits();
        long tasksBefore = h.count("select count(*) from task where table_id = ?::uuid", tableId(1));

        Resp fourth = scan(token(1));
        assertEquals(429, fourth.status());
        assertEquals("too_many_visits", fourth.body().get("error").asText());
        assertEquals("free", h.tableState(1));
        assertEquals(tasksBefore, h.count("select count(*) from task where table_id = ?::uuid", tableId(1)));
        // every kind of guest action on the free table is refused the same way
        assertEquals(429, guest(token(1) + "/bill", "").status());
        assertEquals(429, guest(token(1) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
        assertEquals("free", h.tableState(1));

        JsonNode misuse = h.get(h.owner(), alerts).body().get("qrMisuse");
        assertEquals(1, misuse.size());
        assertEquals(tableId(1), misuse.get(0).get("tableId").asText());
        assertEquals("T1", misuse.get(0).get("tableName").asText());
        assertEquals(3, misuse.get(0).get("refusals").asInt());
        assertTrue(misuse.get(0).has("since") && misuse.get(0).has("last"));
        // other tables are not touched
        assertEquals(201, scan(token(8)).status());
    }

    @Test
    void staffSeatedAndOccupiedTablesAreNotAffected() throws Exception {
        threeVisits();
        assertEquals(429, scan(token(1)).status());
        // staff seat the table: the guests there can act, as often as they like
        assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(1) + "/state", "{\"state\":\"seated\"}").status());
        assertEquals(201, scan(token(1)).status());
        assertEquals(201, guest(token(1) + "/bill", "").status());
        // a table that was already occupied never counted a visit
        for (int i = 0; i < 5; i++) assertEquals(201, scan(token(4)).status());
        assertEquals(1, h.get(h.owner(), alerts).body().get("qrMisuse").size());
    }

    @Test
    void visitsOlderThanAnHourDoNotCount() throws Exception {
        threeVisits();
        h.update("update table_event set occurred_at = now() - interval '61 minutes' where table_id = ?::uuid"
                + " and type = 'table.seated'", tableId(1));
        assertEquals(201, scan(token(1)).status());
    }

    @Test
    void rotatingTheCodeStartsAgainAndClearsTheAlert() throws Exception {
        threeVisits();
        assertEquals(429, scan(token(1)).status());
        assertEquals(1, h.get(h.owner(), alerts).body().get("qrMisuse").size());

        Resp rotated = h.post(h.owner(), "/api/venues/" + VENUE + "/tables/" + tableId(1) + "/qr/rotate", "");
        assertEquals(200, rotated.status());
        String fresh = rotated.body().get("token").asText();
        assertEquals(0, h.get(h.owner(), alerts).body().get("qrMisuse").size());
        assertEquals(404, scan(token(1)).status());
        assertEquals(201, scan(fresh).status());
    }

    @Test
    void guestResponsesCarryNoStaffIds() throws Exception {
        Resp accepted = guest(token(2) + "/bill", "");
        String id = accepted.body().get("task").get("id").asText();
        assertEquals(200, h.post(h.arta(), "/api/tasks/" + id + "/accept", "").status());
        h.update("update task set accepted_at = now() - interval '6 minutes' where id = ?::uuid", id);
        // the repeat after 5 minutes reopens it; a repeat while accepted by someone else would have shown acceptedBy
        for (Resp r : new Resp[] {
            guest(token(2) + "/bill", ""),
            guest(token(4) + "/call", ""),
            guest(token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1"))}) {
            assertEquals(201, r.status());
            JsonNode task = r.body().get("task");
            assertEquals(java.util.Set.of("id", "type", "status"), fieldNames(task));
            assertTrue(!r.body().toString().contains(Harness.ARTA));
        }
        // and a replay of a stored answer (Idempotency-Key) has the same shape
        String key = java.util.UUID.randomUUID().toString();
        clock.advance(java.time.Duration.ofMinutes(1));
        Resp first = h.postWithHeaders("/api/guest/" + token(4) + "/call", "", "Idempotency-Key", key);
        Resp replay = h.postWithHeaders("/api/guest/" + token(4) + "/call", "", "Idempotency-Key", key);
        assertEquals(first.body(), replay.body());
        assertEquals(java.util.Set.of("id", "type", "status"), fieldNames(replay.body().get("task")));
        // a row stored before the deploy holds the whole task, staff id included: the replay cuts it down
        h.update("update guest_idempotency set response = jsonb_set(response, '{task}',"
                + " (response->'task') || jsonb_build_object('acceptedBy', ?::text, 'priority', 'high')) where idem_key = ?",
                Harness.ARTA, key);
        Resp legacy = h.postWithHeaders("/api/guest/" + token(4) + "/call", "", "Idempotency-Key", key);
        assertEquals(java.util.Set.of("id", "type", "status"), fieldNames(legacy.body().get("task")));
        assertEquals(first.body(), legacy.body());
        assertTrue(!legacy.body().toString().contains(Harness.ARTA));
    }

    static java.util.Set<String> fieldNames(JsonNode node) {
        java.util.Set<String> names = new java.util.TreeSet<>();
        node.fieldNames().forEachRemaining(names::add);
        return names;
    }
}
