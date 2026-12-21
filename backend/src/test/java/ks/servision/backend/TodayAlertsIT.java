package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.UUID;
import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.Test;

/** Today's numbers on a scripted day (with the Europe/Belgrade day boundary) and the alert conditions. */
class TodayAlertsIT {
    static final String TODAY = "/api/venues/" + VENUE + "/today";
    static final String ALERTS = "/api/venues/" + VENUE + "/alerts";

    static int seq = 0;

    /** A closed tab with one order of the given lines (quantities) placed at {@code at}. */
    static void order(Harness h, String at, long totalE4, int... quantities) throws Exception {
        UUID tab = UUID.randomUUID();
        UUID order = UUID.randomUUID();
        h.update("insert into tab (id, venue_id, table_id, status, opened_at, closed_at) values (?, ?::uuid, ?::uuid, 'closed',"
                + " ?::timestamptz, ?::timestamptz)", tab, VENUE, tableId(1), at, at);
        h.update("insert into guest_order (id, tab_id, total_e4, placed_at) values (?, ?, ?, ?::timestamptz)", order, tab, totalE4, at);
        for (int q : quantities) {
            h.update("insert into order_line (order_id, menu_item_id, name_snapshot, unit_price_e4_snapshot, vat_letter, quantity)"
                    + " values (?, null, 'Makiato', 10000, 'E', ?)", order, q);
        }
    }

    static void event(Harness h, String type, String at, String payload) throws Exception {
        h.update("insert into table_event (id, venue_id, table_id, occurred_at, type, source, payload) values"
                + " (?, ?::uuid, ?::uuid, ?::timestamptz, ?, 'qr', ?::jsonb)", UUID.randomUUID(), VENUE, tableId(2), at, type, payload);
    }

    /** A task created at {@code at}; accepted {@code acceptSeconds} later (null: never). */
    static void task(Harness h, String at, Integer acceptSeconds, int level, String status) throws Exception {
        h.update("insert into task (id, venue_id, table_id, type, priority, status, escalation_level, created_at, accepted_by, accepted_at)"
                + " values (?, ?::uuid, ?::uuid, 'call', 'high', ?, ?, ?::timestamptz, ?::uuid, ?::timestamptz + (?::int * interval '1 second'))",
                UUID.randomUUID(), VENUE, tableId(3), status, level, at, acceptSeconds == null ? null : ARTA, at, acceptSeconds);
    }

    @Test
    void numbersOfAScriptedDayRespectTheLocalDayBoundary() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            // 15 June 2026 is CEST (UTC+2): the local day runs 2026-06-14T22:00Z to 2026-06-15T22:00Z
            order(h, "2026-06-14T21:59:59Z", 99999, 9);   // 14 June, last second
            order(h, "2026-06-14T22:00:00Z", 30000, 2, 1); // 15 June, first second
            order(h, "2026-06-15T21:59:59Z", 40000, 4);   // 15 June, last second
            order(h, "2026-06-15T22:00:00Z", 50000, 5);   // 16 June, first second
            for (String at : new String[] {"2026-06-15T08:00:00Z", "2026-06-15T09:00:00Z", "2026-06-15T10:00:00Z", "2026-06-14T21:00:00Z"}) {
                event(h, "service.call", at, "{}");
            }
            event(h, "service.bill", "2026-06-15T11:00:00Z", "{}");
            event(h, "service.bill", "2026-06-15T12:00:00Z", "{}");
            event(h, "staff.guests_left", "2026-06-15T13:00:00Z", "{}");
            event(h, "staff.override", "2026-06-15T14:00:00Z", "{\"from\":\"ordered\",\"to\":\"free\"}");          // a visit ended
            event(h, "staff.override", "2026-06-15T14:05:00Z", "{\"from\":\"needs_clearing\",\"to\":\"free\"}");   // clearing, not a turn
            event(h, "staff.override", "2026-06-15T14:10:00Z", "{\"from\":\"seated\",\"to\":\"ordered\"}");       // still occupied
            event(h, "staff.guests_left", "2026-06-15T22:30:00Z", "{}");                                           // next day
            task(h, "2026-06-15T08:00:00Z", 10, 0, "accepted");
            task(h, "2026-06-15T08:10:00Z", 20, 0, "accepted");
            task(h, "2026-06-15T08:20:00Z", 30, 1, "accepted");
            task(h, "2026-06-15T08:30:00Z", 100, 0, "done");
            task(h, "2026-06-15T09:00:00Z", null, 2, "escalated");
            task(h, "2026-06-14T09:00:00Z", 5, 0, "accepted"); // the day before

            JsonNode d = h.get(h.owner(), TODAY + "?date=2026-06-15").body();
            assertEquals("2026-06-15", d.get("date").asText());
            assertEquals("Europe/Belgrade", d.get("timezone").asText());
            assertEquals("2026-06-14T22:00:00Z", d.get("from").asText());
            assertEquals("2026-06-15T22:00:00Z", d.get("to").asText());
            assertEquals(2, d.get("orders").asInt());
            assertEquals(7, d.get("items").asInt(), "2 + 1 + 4");
            assertEquals(70000, d.get("revenueE4").asLong());
            assertEquals(3, d.get("guestCalls").asInt());
            assertEquals(2, d.get("billRequests").asInt());
            assertEquals(2, d.get("tablesTurned").asInt(), "a finished bill and an override of an occupied table");
            assertEquals(4, d.at("/timeToAccept/count").asInt());
            assertEquals(25.0, d.at("/timeToAccept/medianSeconds").asDouble(), 0.01);
            assertEquals(79.0, d.at("/timeToAccept/p90Seconds").asDouble(), 0.01);
            assertEquals(2, d.get("escalations").asInt(), "tasks that escalated at least once");

            // the day before and after: only their own rows
            JsonNode before = h.get(h.owner(), TODAY + "?date=2026-06-14").body();
            assertEquals(1, before.get("orders").asInt());
            assertEquals(9, before.get("items").asInt());
            assertEquals(1, before.get("guestCalls").asInt());
            assertEquals(1, before.at("/timeToAccept/count").asInt());
            assertEquals(5.0, before.at("/timeToAccept/medianSeconds").asDouble(), 0.01);
            JsonNode after = h.get(h.owner(), TODAY + "?date=2026-06-16").body();
            assertEquals(1, after.get("orders").asInt());
            assertEquals(1, after.get("tablesTurned").asInt());
            // an empty day
            JsonNode empty = h.get(h.owner(), TODAY + "?date=2026-06-20").body();
            assertEquals(0, empty.get("orders").asInt());
            assertEquals(0, empty.at("/timeToAccept/count").asInt());
            assertTrue(empty.at("/timeToAccept/medianSeconds").isNull());
        }
    }

    @Test
    void winterAndDaylightSavingDaysAreLocal() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            // 10 December is CET (UTC+1): the day starts at 23:00Z the evening before
            order(h, "2026-12-09T22:59:59Z", 1);
            order(h, "2026-12-09T23:00:00Z", 1, 1);
            assertEquals(1, h.get(h.owner(), TODAY + "?date=2026-12-09").body().get("orders").asInt());
            assertEquals(1, h.get(h.owner(), TODAY + "?date=2026-12-10").body().get("orders").asInt());
            // 29 March 2026: the clocks go forward at 01:00Z, a 23-hour day
            JsonNode spring = h.get(h.owner(), TODAY + "?date=2026-03-29").body();
            assertEquals("2026-03-28T23:00:00Z", spring.get("from").asText());
            assertEquals("2026-03-29T22:00:00Z", spring.get("to").asText());
            // 25 October: back again, 25 hours
            JsonNode autumn = h.get(h.owner(), TODAY + "?date=2026-10-25").body();
            assertEquals("2026-10-24T22:00:00Z", autumn.get("from").asText());
            assertEquals("2026-10-25T23:00:00Z", autumn.get("to").asText());
        }
    }

    @Test
    void withoutADateTodayIsTheVenuesLocalDateOnTheServerClock() throws Exception {
        TestClock clock = new TestClock(); // 2026-10-31T12:00Z, CET
        try (Harness h = Harness.start(Settings.withoutEscalation().withAuth(AuthSettings.forTests().withClock(clock)))) {
            assertEquals("2026-10-31", h.get(h.owner(), TODAY).body().get("date").asText());
            clock.advance(Duration.ofHours(11).plusMinutes(30)); // 23:30Z is half past midnight in Prishtina
            assertEquals("2026-11-01", h.get(h.owner(), TODAY).body().get("date").asText());
            assertEquals(400, h.get(h.owner(), TODAY + "?date=yesterday").status());
            assertEquals(400, h.get(h.owner(), TODAY + "?date=2026-13-40").status());
        }
    }

    @Test
    void todayCountsWhatTheLiveFlowWrites() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            JsonNode base = h.get(h.owner(), TODAY).body();
            assertEquals(201, h.post("/api/guest/" + token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "2")).status());
            assertEquals(201, h.post("/api/guest/" + token(4) + "/call", "").status());
            String bill = h.post("/api/guest/" + token(4) + "/bill", "").body().at("/task/id").asText();
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + bill + "/accept", "").status());
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + bill + "/done", "").status());
            JsonNode d = h.get(h.owner(), TODAY).body();
            assertEquals(1, d.get("orders").asInt());
            assertEquals(2, d.get("items").asInt());
            assertEquals(20000, d.get("revenueE4").asLong());
            assertEquals(1, d.get("guestCalls").asInt());
            assertEquals(1, d.get("billRequests").asInt());
            assertEquals(1, d.get("tablesTurned").asInt());
            assertEquals(base.at("/timeToAccept/count").asInt() + 1, d.at("/timeToAccept/count").asInt());
        }
    }

    @Test
    void todayAndAlertsAreForOwnersAndManagers() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String manager = h.manager("4321");
            String other = h.otherOwner();
            for (String path : new String[] {TODAY, ALERTS}) {
                assertEquals(200, h.get(h.owner(), path).status());
                assertEquals(200, h.get(manager, path).status());
                assertEquals(403, h.get(h.arta(), path).status());
                assertEquals(403, h.get(other, path).status());
            }
        }
    }

    // ---- alerts ----

    @Test
    void alertsListEscalatedTasksStuckTablesAndStaleStations() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String owner = h.owner();
            JsonNode a = h.get(owner, ALERTS).body();
            assertEquals(0, a.get("escalatedTasks").size(), "the seeded tasks are open, not escalated");
            assertEquals(0, a.get("tables").size(), "T5 (5 min) and T7 (3 min) are under the 10 minute threshold");
            assertEquals(0, a.get("stations").size());
            assertEquals(10, a.get("tableAlertMinutes").asInt());

            // an escalated task shows; an accepted one does not
            h.update("update task set status = 'escalated', escalation_level = 2 where id = ?::uuid", Harness.TASK_CALL_T3);
            h.update("update task set status = 'accepted', accepted_by = ?::uuid where id = ?::uuid", ARTA, Harness.TASK_BILL_T5);
            JsonNode tasks = h.get(owner, ALERTS).body().get("escalatedTasks");
            assertEquals(1, tasks.size());
            assertEquals(Harness.TASK_CALL_T3, tasks.get(0).get("id").asText());
            assertEquals("T3", tasks.get(0).get("tableName").asText());
            assertEquals(2, tasks.get(0).get("escalationLevel").asInt());

            // tables in bill_requested or needs_clearing for longer than the threshold
            h.update("update table_state set since = now() - interval '12 minutes' where table_id = ?::uuid", tableId(5));
            h.update("update table_state set since = now() - interval '9 minutes' where table_id = ?::uuid", tableId(7));
            h.update("update table_state set since = now() - interval '60 minutes' where table_id = ?::uuid", tableId(2)); // ordered: not an alert
            JsonNode tables = h.get(owner, ALERTS).body().get("tables");
            assertEquals(1, tables.size());
            assertEquals("T5", tables.get(0).get("tableName").asText());
            assertEquals("bill_requested", tables.get(0).get("state").asText());
            assertTrue(tables.get(0).get("minutes").asInt() >= 12);
            // the threshold is a setting
            assertEquals(200, h.put(owner, "/api/venues/" + VENUE + "/settings", "{\"tableAlertMinutes\":5}").status());
            JsonNode lower = h.get(owner, ALERTS).body();
            assertEquals(5, lower.get("tableAlertMinutes").asInt());
            assertEquals("T5,T7", String.join(",", lower.get("tables").findValuesAsText("tableName")));
            assertEquals("needs_clearing", lower.at("/tables/1/state").asText());
        }
    }

    @Test
    void aStationNotSeenForFiveMinutesIsAnAlertUntilItIsSeenAgain() throws Exception {
        TestClock clock = new TestClock();
        try (Harness h = Harness.start(Settings.withoutEscalation().withAuth(AuthSettings.forTests().withClock(clock)))) {
            String station = StationIT.pair(h, "Bar").get("token").asText();
            assertEquals(0, h.get(h.owner(), ALERTS).body().get("stations").size());
            clock.advance(Duration.ofMinutes(5));
            assertEquals(0, h.get(h.owner(), ALERTS).body().get("stations").size(), "exactly five minutes is not more than five");
            clock.advance(Duration.ofSeconds(30));
            JsonNode stale = h.get(h.owner(), ALERTS).body().get("stations");
            assertEquals(1, stale.size());
            assertEquals("Bar", stale.get(0).get("name").asText());
            assertEquals(5, stale.get(0).get("minutes").asInt());
            Resp me = h.get(station, "/api/me");
            assertEquals(200, me.status());
            assertEquals(0, h.get(h.owner(), ALERTS).body().get("stations").size(), "an authenticated request marks it seen");
        }
    }
}
