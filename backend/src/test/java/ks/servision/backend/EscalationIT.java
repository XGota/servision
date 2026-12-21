package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class EscalationIT {
    static Escalation ms(long high, long medium, long low) {
        return Escalation.of(Duration.ofMillis(high), Duration.ofMillis(medium), Duration.ofMillis(low));
    }

    static Settings settings(Escalation e) {
        return Settings.withoutEscalation().withEscalation(e);
    }

    static String taskStatus(Harness h, String id) throws Exception {
        return h.strings("select status || ':' || escalation_level from task where id = ?::uuid", id).get(0);
    }

    @Test
    void highTaskEscalatesOneStepPerThresholdUpToLevel3() throws Exception {
        try (Harness h = Harness.start(settings(ms(200, 10 * 60_000, 10 * 60_000)));
                WsClient ws = WsClient.authed(h.base, Harness.VENUE, h.owner())) {
            // the seeded open tasks are minutes old and escalate at once; this test follows the new one
            String id = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            List<Integer> levels = new ArrayList<>();
            while (levels.isEmpty() || levels.get(levels.size() - 1) < 3) {
                JsonNode m = ws.await(WsClient.type("task.upserted").and(x -> x.get("task").get("id").asText().equals(id)));
                levels.add(m.get("task").get("escalationLevel").asInt());
                if (levels.size() > 1) assertEquals("escalated", m.get("task").get("status").asText());
            }
            assertEquals(List.of(0, 1, 2, 3), levels);
            assertEquals("escalated:3", taskStatus(h, id));
            // and it stops there
            Thread.sleep(700);
            assertEquals("escalated:3", taskStatus(h, id));
            assertTrue(ws.messages.stream().noneMatch(m -> m.path("task").path("id").asText().equals(id)));
        }
    }

    @Test
    void thresholdsAreChosenByPriority() throws Exception {
        try (Harness h = Harness.start(settings(ms(10 * 60_000, 150, 10 * 60_000)))) {
            String order = h.post("/api/guest/" + token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1"))
                    .body().get("task").get("id").asText();
            String call = h.post("/api/guest/" + token(3) + "/call", "").body().get("task").get("id").asText();
            Harness.await("medium task at level 3", 5000, () -> {
                try {
                    return taskStatus(h, order).equals("escalated:3");
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            assertEquals("open:0", taskStatus(h, call));
        }
    }

    @Test
    void escalatedTaskCanStillBeAcceptedAndThenStops() throws Exception {
        try (Harness h = Harness.start(settings(ms(150, 10 * 60_000, 10 * 60_000)))) {
            String id = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            Harness.await("level 1", 5000, () -> {
                try {
                    return !taskStatus(h, id).equals("open:0");
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            var accepted = h.post(h.arta(), "/api/tasks/" + id + "/accept", "");
            assertEquals(200, accepted.status());
            String frozen = taskStatus(h, id);
            assertTrue(frozen.startsWith("accepted:"), frozen);
            Thread.sleep(600);
            assertEquals(frozen, taskStatus(h, id));
        }
    }

    @Test
    void timersAreRederivedFromTheDatabaseAfterARestart() throws Exception {
        Settings never = settings(ms(10 * 60_000, 10 * 60_000, 10 * 60_000));
        try (Harness h = Harness.start(never)) {
            String id = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            assertEquals("open:0", taskStatus(h, id));
            h.stopServer();
            // the old process is gone with its timers; a new one with short thresholds takes over
            Thread.sleep(300);
            assertEquals("open:0", taskStatus(h, id));
            h.startServer(settings(ms(100, 100, 100)));
            Harness.await("task escalated to level 3 after restart", 5000, () -> {
                try {
                    return taskStatus(h, id).equals("escalated:3");
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            // the seeded tasks, open since before the restart, were picked up too
            Harness.await("seeded tasks escalated", 5000, () -> {
                try {
                    return h.count("select count(*) from task where status <> 'escalated' or escalation_level <> 3") == 0;
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
        }
    }
}
