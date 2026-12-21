package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.BLERIM;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.Test;

/** Accepted tasks must not stay with someone who cannot finish them: a disabled waiter, or one who walked away. */
class StrandedTasksIT {
    static String accept(Harness h, String waiter, String task) throws Exception {
        assertEquals(200, h.post(waiter, "/api/tasks/" + task + "/accept", "").status());
        return task;
    }

    static String state(Harness h, String id) throws Exception {
        return h.strings("select status || ':' || escalation_level || ':' || coalesce(accepted_by::text, '-')"
                + " from task where id = ?::uuid", id).get(0);
    }

    @Test
    void disablingAMemberReopensTheirAcceptedTasksAndPublishesThem() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation());
                WsClient ws = WsClient.authed(h.base, VENUE, h.owner())) {
            String mine1 = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            String mine2 = h.post("/api/guest/" + token(3) + "/call", "").body().get("task").get("id").asText();
            String theirs = h.post("/api/guest/" + token(2) + "/call", "").body().get("task").get("id").asText();
            String done = h.post("/api/guest/" + token(5) + "/call", "").body().get("task").get("id").asText();
            accept(h, h.arta(), mine1);
            accept(h, h.arta(), mine2);
            accept(h, h.blerim(), theirs);
            accept(h, h.arta(), done);
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + done + "/done", "").status());
            ws.messages.clear();

            assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/staff/" + ARTA + "/disable", "").status());

            assertEquals("open:0:-", state(h, mine1));
            assertEquals("open:0:-", state(h, mine2));
            assertTrue(state(h, theirs).endsWith(BLERIM), "another waiter's task is left alone");
            assertTrue(state(h, done).startsWith("done:"), "a finished task stays finished");
            // waiters see both again: task.upserted, open, nobody holding them
            for (int i = 0; i < 2; i++) {
                JsonNode t = ws.await(WsClient.type("task.upserted").and(
                        x -> x.get("task").get("id").asText().equals(mine1) || x.get("task").get("id").asText().equals(mine2)))
                        .get("task");
                assertEquals("open", t.get("status").asText());
                assertTrue(t.get("acceptedBy").isNull());
                assertTrue(t.get("acceptedAt").isNull());
            }
            // and any waiter can take one now
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + mine1 + "/accept", "").status());
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + mine1 + "/done", "").status());
        }
    }

    @Test
    void disablingLeavesTheAcceptedTasksOfEndedVisitsAlone() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String live = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            String freed = h.post("/api/guest/" + token(3) + "/call", "").body().get("task").get("id").asText();
            String newParty = h.post("/api/guest/" + token(2) + "/call", "").body().get("task").get("id").asText();
            for (String id : new String[] {live, freed, newParty}) accept(h, h.arta(), id);
            // table 3 was cleared since; table 2 is occupied again by guests who arrived after the task was made
            h.update("update table_state set state = 'free' where table_id = ?::uuid", Harness.tableId(3));
            h.update("update table_state set visit_started_at = now() + interval '1 hour' where table_id = ?::uuid",
                    Harness.tableId(2));

            assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/staff/" + ARTA + "/disable", "").status());

            assertEquals("open:0:-", state(h, live));
            assertTrue(state(h, freed).startsWith("cancelled:"), state(h, freed));
            assertTrue(state(h, newParty).startsWith("cancelled:"), state(h, newParty));
        }
    }

    @Test
    void disablingTheAcceptorOfALiveClearTaskReopensItSoAnotherWaiterCanFreeTheTable() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation());
                WsClient ws = WsClient.authed(h.base, VENUE, h.owner())) {
            assertEquals(201, h.post("/api/guest/" + token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
            String bill = h.post("/api/guest/" + token(4) + "/bill", "").body().get("task").get("id").asText();
            accept(h, h.blerim(), bill);
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + bill + "/done", "").status());
            assertEquals("needs_clearing", h.tableState(4));
            String clear = h.strings("select id::text from task where table_id = ?::uuid and type = 'clear'",
                    Harness.tableId(4)).get(0);
            accept(h, h.arta(), clear);
            ws.messages.clear();

            assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/staff/" + ARTA + "/disable", "").status());

            assertEquals("open:0:-", state(h, clear));
            JsonNode t = ws.await(WsClient.type("task.upserted").and(x -> x.get("task").get("id").asText().equals(clear)))
                    .get("task");
            assertEquals("open", t.get("status").asText());
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + clear + "/accept", "").status());
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + clear + "/done", "").status());
            assertEquals("free", h.tableState(4));
        }
    }

    @Test
    void anAcceptRacingADisableNeverLeavesTheTaskWithTheDisabledMember() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String arta = h.arta();
            java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
            try {
                for (int i = 0; i < 25; i++) {
                    String id = h.strings("insert into task (id, venue_id, table_id, type, priority, status, created_at)"
                            + " values (gen_random_uuid(), ?::uuid, ?::uuid, 'call', 'low', 'open', now()) returning id::text",
                            VENUE, Harness.tableId(4)).get(0);
                    java.util.concurrent.CountDownLatch go = new java.util.concurrent.CountDownLatch(1);
                    var accept = pool.submit(() -> {
                        go.await();
                        return h.post(arta, "/api/tasks/" + id + "/accept", "").status();
                    });
                    var disable = pool.submit(() -> {
                        go.await();
                        return h.post(h.owner(), "/api/venues/" + VENUE + "/staff/" + ARTA + "/disable", "").status();
                    });
                    go.countDown();
                    int acceptStatus = accept.get();
                    assertEquals(200, disable.get());
                    assertTrue(acceptStatus == 200 || acceptStatus == 401 || acceptStatus == 403, "accept: " + acceptStatus);
                    assertEquals(0, h.count("select count(*) from task where accepted_by = ?::uuid and status = 'accepted'",
                            ARTA), "round " + i + ": a disabled member holds a task");
                    h.update("update membership set disabled_at = null where user_id = ?::uuid", ARTA);
                    h.update("update session set revoked_at = null where user_id = ?::uuid", ARTA);
                    h.update("update task set status = 'cancelled' where id = ?::uuid", id);
                }
            } finally {
                pool.shutdownNow();
            }
        }
    }

    @Test
    void aReopenedTaskEscalatesFromTheReopeningNotFromItsCreation() throws Exception {
        Escalation fast = Escalation.of(Duration.ofMillis(1500), Duration.ofMinutes(10), Duration.ofMinutes(10));
        try (Harness h = Harness.start(Settings.withoutEscalation().withEscalation(fast));
                WsClient ws = WsClient.authed(h.base, VENUE, h.owner())) {
            String id = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            accept(h, h.arta(), id);
            Thread.sleep(1800); // older than one threshold: counted from created_at it would escalate at once
            ws.messages.clear();

            long start = System.nanoTime();
            assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/staff/" + ARTA + "/disable", "").status());
            java.util.function.Predicate<JsonNode> mine = x -> x.get("task").get("id").asText().equals(id);
            JsonNode reopened = ws.await(WsClient.type("task.upserted").and(mine)).get("task");
            assertEquals("open", reopened.get("status").asText());
            assertEquals(0, reopened.get("escalationLevel").asInt());
            JsonNode escalated = ws.await(WsClient.type("task.upserted").and(mine)).get("task");
            assertEquals("escalated", escalated.get("status").asText());
            assertEquals(1, escalated.get("escalationLevel").asInt());
            long elapsedMs = (System.nanoTime() - start) / 1_000_000;
            assertTrue(elapsedMs >= 1200, "escalated " + elapsedMs + " ms after the reopening");
        }
    }

    @Test
    void aRepeatedBillRequestReopensATaskAcceptedFiveMinutesAgo() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation());
                WsClient ws = WsClient.authed(h.base, VENUE, h.owner())) {
            // T2 is ordered: the bill moves it to bill_requested and creates the task
            Resp first = h.post("/api/guest/" + token(2) + "/bill", "");
            assertEquals(201, first.status());
            String id = first.body().get("task").get("id").asText();
            accept(h, h.arta(), id);

            // a minute later the waiter is still on it: the guest gets the same task back, nothing changes
            h.update("update task set accepted_at = now() - interval '4 minutes' where id = ?::uuid", id);
            ws.messages.clear();
            Resp early = h.post("/api/guest/" + token(2) + "/bill", "");
            assertEquals(id, early.body().get("task").get("id").asText());
            assertEquals("accepted:0:" + ARTA, state(h, id));

            // five minutes without being finished: it goes back to open, for everyone
            h.update("update task set accepted_at = now() - interval '5 minutes' where id = ?::uuid", id);
            Resp again = h.post("/api/guest/" + token(2) + "/bill", "");
            assertEquals(201, again.status());
            assertEquals(id, again.body().get("task").get("id").asText());
            assertEquals("open", again.body().get("task").get("status").asText());
            assertEquals("open:0:-", state(h, id));
            assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'bring_bill'",
                    Harness.tableId(2)));
            JsonNode published = ws.await(WsClient.type("task.upserted").and(x -> x.get("task").get("id").asText().equals(id)))
                    .get("task");
            assertEquals("open", published.get("status").asText());
            assertTrue(published.get("acceptedBy").isNull());
            assertNotEquals(ARTA, published.path("acceptedBy").asText());

            // and someone else can take it
            assertEquals(200, h.post(h.blerim(), "/api/tasks/" + id + "/accept", "").status());
        }
    }
}
