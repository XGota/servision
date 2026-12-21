package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.TASK_BILL_T5;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class WebSocketIT {
    Harness h;

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation().withWsPing(java.time.Duration.ofMillis(250)));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    WsClient connect() throws Exception {
        return WsClient.authed(h.base, Harness.VENUE, h.owner());
    }

    @Test
    void guestCallIsPushedThenRemovedWhenAccepted() throws Exception {
        try (WsClient ws = connect()) {
            String id = h.post("/api/guest/" + token(1) + "/call", "").body().get("task").get("id").asText();
            // T1 was free: its first guest action also pushes a greet task (before the call)
            JsonNode greet = ws.await(WsClient.type("task.upserted")).get("task");
            assertEquals("greet", greet.get("type").asText());
            assertEquals("medium", greet.get("priority").asText());
            JsonNode upserted = ws.await(WsClient.type("task.upserted"));
            JsonNode task = upserted.get("task");
            assertEquals(id, task.get("id").asText());
            assertEquals("call", task.get("type").asText());
            assertEquals("high", task.get("priority").asText());
            assertEquals("open", task.get("status").asText());
            assertEquals("T1", task.get("tableName").asText());

            assertEquals(200, h.post(h.arta(), "/api/tasks/" + id + "/accept", "").status());
            JsonNode removed = ws.await(WsClient.type("task.removed"));
            assertEquals(id, removed.get("id").asText());
            assertEquals("accepted", removed.get("reason").asText());
        }
    }

    @Test
    void orderPushesTheTaskAndTheTableUpdate() throws Exception {
        try (WsClient ws = connect()) {
            assertEquals(201, h.post("/api/guest/" + token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
            JsonNode task = ws.await(WsClient.type("task.upserted")).get("task");
            assertEquals("confirm_order", task.get("type").asText());
            JsonNode table = ws.await(WsClient.type("table.updated")).get("table");
            assertEquals(tableId(4), table.get("id").asText());
            assertEquals("T4", table.get("name").asText());
            assertEquals("ordered", table.get("state").asText());
            assertEquals("Salla", table.get("area").asText());
        }
    }

    @Test
    void billDoneAndOverrideArePushed() throws Exception {
        try (WsClient ws = connect()) {
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + TASK_BILL_T5 + "/accept", "").status());
            assertEquals(TASK_BILL_T5, ws.await(WsClient.type("task.removed")).get("id").asText());
            assertEquals(200, h.post(h.arta(), "/api/tasks/" + TASK_BILL_T5 + "/done", "").status());
            JsonNode removed = ws.await(WsClient.type("task.removed"));
            assertEquals("done", removed.get("reason").asText());
            JsonNode table = ws.await(WsClient.type("table.updated")).get("table");
            assertEquals("T5", table.get("name").asText());
            assertEquals("needs_clearing", table.get("state").asText());

            assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(8) + "/state",
                    "{\"state\":\"seated\"}").status());
            JsonNode override = ws.await(WsClient.type("table.updated")).get("table");
            assertEquals("T8", override.get("name").asText());
            assertEquals("seated", override.get("state").asText());
        }
    }

    @Test
    void everyClientOfTheVenueReceivesEachMessageInOrder() throws Exception {
        try (WsClient a = connect(); WsClient b = connect()) {
            h.post("/api/guest/" + token(1) + "/call", "");
            h.post("/api/guest/" + token(3) + "/call", "");
            // T1 is free, so its call is preceded by a greet; T3 is attended and gets only the call
            for (WsClient c : new WsClient[] {a, b}) {
                assertEquals("greet", c.await(WsClient.type("task.upserted")).get("task").get("type").asText());
                assertEquals("T1", c.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
                assertEquals("T3", c.await(WsClient.type("task.upserted")).get("task").get("tableName").asText());
            }
        }
    }

    @Test
    void failedWritesPublishNothing() throws Exception {
        try (WsClient ws = connect()) {
            assertEquals(409, h.post(h.arta(), "/api/tasks/" + Harness.TASK_CALL_T3 + "/done", "").status());
            assertEquals(409, h.post("/api/guest/" + token(7) + "/call", "").status());
            // a sentinel: the next message must be the one for this successful call
            h.post("/api/guest/" + token(3) + "/call", "");
            JsonNode first = ws.messages.poll(5, java.util.concurrent.TimeUnit.SECONDS);
            assertEquals("task.upserted", first.get("type").asText());
            assertEquals("T3", first.get("task").get("tableName").asText());
        }
    }

    @Test
    void serverSendsPingsOnAnIdleConnection() throws Exception {
        try (WsClient ws = connect()) {
            Harness.await("two pings", 5000, () -> ws.pings.get() >= 2);
            assertTrue(ws.pings.get() >= 2);
        }
    }
}
