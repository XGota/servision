package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.BLERIM;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.Test;

/** A task of one party's visit must not decide anything for the next party at the same table. */
class VisitIT {
    static String override(Harness h, int table, String state) throws Exception {
        Resp r = h.post(h.owner(), "/api/tables/" + tableId(table) + "/state",
                "{\"state\":\"" + state + "\"}");
        assertEquals(200, r.status());
        return r.body().get("state").asText();
    }

    static String taskStatus(Harness h, String id) throws Exception {
        return h.strings("select status || ':' || escalation_level from task where id = ?::uuid", id).get(0);
    }

    @Test
    void billOfAnEarlierPartyNeitherAnswersForNorEndsTheNextVisit() throws Exception {
        Harness.TestClock clock = new Harness.TestClock();
        try (Harness h = Harness.start(Settings.withoutEscalation().withRateLimitClock(clock))) {
            // party 1 orders and asks for the bill, Arta takes it, then the owner resets the table
            assertEquals(201, h.post("/api/guest/" + token(2) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
            String b1 = h.post("/api/guest/" + token(2) + "/bill", "").body().get("task").get("id").asText();
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + b1 + "/accept", "").status());
            String stray = h.post("/api/guest/" + token(2) + "/call", "").body().get("task").get("id").asText();
            override(h, 2, "needs_clearing");
            override(h, 2, "free");
            // an unclaimed task of party 1 is cancelled; the accepted one stays with Arta
            assertEquals("cancelled:0", taskStatus(h, stray));
            // the seeded confirm_order of T2 and party 1's own
            assertEquals(2, h.count("select count(*) from task where table_id = ?::uuid and type = 'confirm_order'"
                    + " and status = 'cancelled'", tableId(2)));
            assertEquals("accepted:0", taskStatus(h, b1));

            clock.advance(Duration.ofSeconds(61));
            // party 2 orders: a fresh tab, table ordered
            Resp order = h.post("/api/guest/" + token(2) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1"));
            assertEquals(201, order.status());
            assertEquals("ordered", h.tableState(2));
            assertEquals(2, h.count("select count(*) from tab where table_id = ?::uuid", tableId(2)));

            // party 2 asks for the bill: a new task, not party 1's B1
            Resp bill = h.post("/api/guest/" + token(2) + "/bill", "");
            assertEquals(201, bill.status());
            String b2 = bill.body().get("task").get("id").asText();
            assertNotEquals(b1, b2);
            assertEquals("open", bill.body().get("task").get("status").asText());
            assertEquals("bill_requested", bill.body().get("tableState").asText());
            assertEquals("bill_requested", h.tableState(2));
            assertTrue(h.get(h.owner(), "/api/venues/" + Harness.VENUE + "/tasks?status=open").body().toString().contains(b2));

            // Arta finishing party 1's bill changes nothing for party 2
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + b1 + "/done", "").status());
            assertEquals("bill_requested", h.tableState(2));
            assertEquals("bill_requested",
                    h.strings("select status from tab where table_id = ?::uuid and closed_at is null", tableId(2)).get(0));
            assertEquals("open:0", taskStatus(h, b2));
            assertEquals(201, h.post("/api/guest/" + token(2) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());

            // party 2's own bill does end their visit
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + b2 + "/accept", "").status());
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + b2 + "/done", "").status());
            assertEquals("needs_clearing", h.tableState(2));
            assertEquals(0, h.count("select count(*) from tab where table_id = ?::uuid and closed_at is null", tableId(2)));
        }
    }

    @Test
    void endingAVisitCancelsUnclaimedTasksPublishesThemAndStopsTheirTimers() throws Exception {
        Settings fast = Settings.withoutEscalation().withEscalation(
                Escalation.of(Duration.ofMillis(700), Duration.ofMillis(700), Duration.ofMillis(700)));
        try (Harness h = Harness.start(fast); WsClient ws = WsClient.authed(h.base, Harness.VENUE, h.owner())) {
            String call = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            String order = h.post("/api/guest/" + token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1"))
                    .body().get("task").get("id").asText();
            assertEquals("needs_clearing", override(h, 4, "needs_clearing"));

            java.util.Set<String> cancelled = new java.util.HashSet<>();
            while (!cancelled.containsAll(java.util.Set.of(call, order))) {
                JsonNode m = ws.await(m2 -> m2.path("type").asText().equals("task.removed")
                        && m2.path("reason").asText().equals("cancelled"));
                cancelled.add(m.get("id").asText());
            }
            assertEquals("cancelled:0", taskStatus(h, call));
            assertEquals("cancelled:0", taskStatus(h, order));
            ws.messages.clear();

            // well past every threshold: still cancelled at level 0, nothing re-published for them
            Thread.sleep(2200);
            assertEquals("cancelled:0", taskStatus(h, call));
            assertEquals("cancelled:0", taskStatus(h, order));
            assertTrue(ws.messages.stream().noneMatch(m -> {
                String id = m.path("task").path("id").asText();
                return id.equals(call) || id.equals(order);
            }));
            // and they are not offered to waiters
            String open = h.get(h.owner(), "/api/venues/" + Harness.VENUE + "/tasks?status=open,escalated").body().toString();
            assertTrue(!open.contains(call) && !open.contains(order));
        }
    }

    @Test
    void billDoneCancelsTheOtherUnclaimedTasksOfTheTable() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String bill = h.post("/api/guest/" + token(4) + "/bill", "").body().get("task").get("id").asText();
            String call = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + bill + "/accept", "").status());
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + bill + "/done", "").status());
            assertEquals("needs_clearing", h.tableState(4));
            assertEquals("cancelled:0", taskStatus(h, call));
        }
    }
}
