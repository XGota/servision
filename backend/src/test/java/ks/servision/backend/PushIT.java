package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.Test;

/** Push: token upsert and removal, routing to the waiters of the table's section, escalation, and the disabled real sender. */
class PushIT {
    static final String TOKENS = "/api/me/push-tokens";
    static final String ARTA_TOKEN = "ExponentPushToken[arta-phone-1]";
    static final String BLERIM_TOKEN = "ExponentPushToken[blerim-phone]";
    static final String DRITA_TOKEN = "ExponentPushToken[drita-phone1]";

    static String body(String token, String device) {
        return "{\"token\":\"" + token + "\",\"deviceId\":\"" + device + "\",\"platform\":\"android\"}";
    }

    static String callAt(Harness h, int table) throws Exception {
        Resp r = h.post("/api/guest/" + token(table) + "/call", "");
        assertEquals(201, r.status());
        return r.body().at("/task/id").asText();
    }

    static void register(Harness h, String session, String token, String device) throws Exception {
        assertEquals(200, h.post(session, TOKENS, body(token, device)).status());
    }

    // ---- tokens ----

    @Test
    void registeringATokenIsAnUpsertPerUserAndDevice() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String arta = h.arta();
            Resp first = h.post(arta, TOKENS, body(ARTA_TOKEN, "pixel-1"));
            assertEquals(200, first.status());
            assertEquals("pixel-1", first.body().get("deviceId").asText());
            // the same device again with a refreshed token: still one row
            register(h, arta, "ExponentPushToken[arta-phone-2]", "pixel-1");
            assertEquals(1, h.count("select count(*) from push_token"));
            assertEquals("ExponentPushToken[arta-phone-2]", h.strings("select token from push_token").get(0));
            // a second device is a second row
            register(h, arta, ARTA_TOKEN, "tablet-1");
            assertEquals(2, h.count("select count(*) from push_token"));
            // a phone handed to another user belongs to that user from then on
            register(h, h.blerim(), ARTA_TOKEN, "tablet-1");
            assertEquals(2, h.count("select count(*) from push_token"));
            assertEquals(1, h.count("select count(*) from push_token where user_id = ?::uuid", Harness.BLERIM));
            assertEquals(1, h.count("select count(*) from push_token where user_id = ?::uuid", Harness.ARTA));
            // audited, without the token
            assertEquals(4, h.count("select count(*) from audit_log where action = 'push_token.register'"));
            assertEquals(0, h.count("select count(*) from audit_log where details::text like '%ExponentPushToken%'"));

            assertEquals(422, h.post(arta, TOKENS, body("not-a-token", "x")).status());
            assertEquals("invalid_token", h.post(arta, TOKENS, body("not-a-token", "x")).body().get("error").asText());
            assertEquals(422, h.post(arta, TOKENS, "{\"token\":\"" + ARTA_TOKEN + "\"}").status());
            assertEquals(400, h.post(arta, TOKENS, "[]").status());
            assertEquals(401, h.post(TOKENS, body(ARTA_TOKEN, "x")).status());
        }
    }

    @Test
    void aTokenIsRemovedByDeleteAndBySigningOut() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String arta = h.arta();
            register(h, arta, ARTA_TOKEN, "pixel-1");
            register(h, arta, "ExponentPushToken[arta-phone-2]", "tablet-1");
            assertEquals(204, h.delete(arta, TOKENS + "/pixel-1").status());
            assertEquals(1, h.count("select count(*) from push_token"));
            assertEquals(204, h.delete(arta, TOKENS + "/pixel-1").status());
            assertEquals(1, h.count("select count(*) from audit_log where action = 'push_token.remove'"));
            // another user's device id is not theirs to delete
            assertEquals(204, h.delete(h.blerim(), TOKENS + "/tablet-1").status());
            assertEquals(1, h.count("select count(*) from push_token"));

            // signing out forgets the tokens that session registered
            assertEquals(204, h.post(arta, "/api/auth/logout", "").status());
            assertEquals(0, h.count("select count(*) from push_token"));
        }
    }

    @Test
    void aStationHasNoPushTokens() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String station = StationIT.pair(h, "Bar").get("token").asText();
            assertEquals(403, h.post(station, TOKENS, body(ARTA_TOKEN, "pixel-1")).status());
            assertEquals(403, h.delete(station, TOKENS + "/pixel-1").status());
        }
    }

    // ---- routing ----

    @Test
    void aNewHighPriorityTaskGoesToTheWaitersOfTheTablesSectionOnly() throws Exception {
        RecordingPushSender push = new RecordingPushSender();
        try (Harness h = Harness.start(Settings.withoutEscalation().withPush(push))) {
            register(h, h.arta(), ARTA_TOKEN, "a");
            register(h, h.blerim(), BLERIM_TOKEN, "b");
            register(h, h.owner(), DRITA_TOKEN, "d");

            // T3 is in Salla (Arta), T6 in Terasa (Blerim)
            String t3 = callAt(h, 3);
            Harness.await("the push", 3000, () -> !push.recipients(t3, "task.created").isEmpty());
            assertEquals(List.of(ARTA_TOKEN), push.recipients(t3, "task.created"));
            String t6 = callAt(h, 6);
            Harness.await("the push", 3000, () -> !push.recipients(t6, "task.created").isEmpty());
            assertEquals(List.of(BLERIM_TOKEN), push.recipients(t6, "task.created"));

            ExpoPushSender.Message m = push.messages().stream().filter(x -> t3.equals(x.data().get("taskId"))).findFirst().orElseThrow();
            assertEquals("T3", m.body());
            assertEquals("call", m.data().get("type"));
            assertEquals(VENUE, m.data().get("venueId"));

            // the greet task (medium) of a first guest action and an order's confirm task are not pushed
            push.clear();
            Resp order = h.post("/api/guest/" + token(1) + "/orders", "{\"lines\":[{\"menuItemId\":\""
                    + h.strings("select id::text from menu_item limit 1").get(0) + "\",\"quantity\":1}]}");
            assertEquals(201, order.status());
            Thread.sleep(300);
            assertEquals(0, push.messages().size());
            // a bill request is high priority
            String bill = h.post("/api/guest/" + token(1) + "/bill", "").body().at("/task/id").asText();
            Harness.await("the push", 3000, () -> !push.recipients(bill, "task.created").isEmpty());
            assertEquals(List.of(ARTA_TOKEN), push.recipients(bill, "task.created"));
        }
    }

    @Test
    void withoutSectionsEveryWaiterOfTheVenueGetsIt() throws Exception {
        RecordingPushSender push = new RecordingPushSender();
        try (Harness h = Harness.start(Settings.withoutEscalation().withPush(push))) {
            register(h, h.arta(), ARTA_TOKEN, "a");
            register(h, h.blerim(), BLERIM_TOKEN, "b");
            register(h, h.owner(), DRITA_TOKEN, "d");
            h.update("delete from section_table");
            h.update("delete from section");

            String t3 = callAt(h, 3);
            Harness.await("the push", 3000, () -> push.recipients(t3, "task.created").size() >= 2);
            assertEquals(List.of(ARTA_TOKEN, BLERIM_TOKEN), push.recipients(t3, "task.created").stream().sorted().toList());

            // a section nobody is assigned to is no section either
            h.update("insert into section (id, venue_id, name) values ('00000000-0000-4000-8000-000000000701', ?::uuid, 'Bar')", VENUE);
            h.update("insert into section_table (section_id, table_id) values ('00000000-0000-4000-8000-000000000701', ?::uuid)", Harness.tableId(4));
            String t4 = callAt(h, 4);
            Harness.await("the push", 3000, () -> push.recipients(t4, "task.created").size() >= 2);
            assertEquals(2, push.recipients(t4, "task.created").size());
        }
    }

    @Test
    void tokensOfSignedOutOrDisabledWaitersGetNothing() throws Exception {
        RecordingPushSender push = new RecordingPushSender();
        try (Harness h = Harness.start(Settings.withoutEscalation().withPush(push))) {
            register(h, h.arta(), ARTA_TOKEN, "a");
            register(h, h.blerim(), BLERIM_TOKEN, "b");
            // Blerim is disabled: he leaves his section and his session is revoked, so T6 has no assigned waiter left
            // and falls back to the venue's waiters; his own token is not among them
            assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/staff/" + Harness.BLERIM + "/disable", "").status());
            String t6 = callAt(h, 6);
            Harness.await("the push", 3000, () -> !push.recipients(t6, "task.created").isEmpty());
            assertEquals(List.of(ARTA_TOKEN), push.recipients(t6, "task.created"));
            // Arta signs out: nobody is left for Salla either
            assertEquals(204, h.post(h.arta(), "/api/auth/logout", "").status());
            String t3 = callAt(h, 3);
            Thread.sleep(300);
            assertEquals(List.of(), push.recipients(t3, "task.created"));
        }
    }

    @Test
    void anEscalationIsPushedToTheSameWaiters() throws Exception {
        RecordingPushSender push = new RecordingPushSender();
        Settings settings = Settings.withoutEscalation().withPush(push)
                .withEscalation(EscalationIT.ms(300, 10 * 60_000, 10 * 60_000));
        try (Harness h = Harness.start(settings)) {
            register(h, h.arta(), ARTA_TOKEN, "a");
            register(h, h.blerim(), BLERIM_TOKEN, "b");
            String t6 = callAt(h, 6);
            Harness.await("the escalation push", 5000, () -> !push.recipients(t6, "task.escalated").isEmpty());
            assertEquals(BLERIM_TOKEN, push.recipients(t6, "task.escalated").get(0));
            assertTrue(push.recipients(t6, "task.escalated").stream().noneMatch(ARTA_TOKEN::equals));
            ExpoPushSender.Message m = push.messages().stream()
                    .filter(x -> t6.equals(x.data().get("taskId")) && "task.escalated".equals(x.data().get("kind"))).findFirst().orElseThrow();
            assertEquals(1, m.data().get("escalationLevel"));
        }
    }

    // ---- the real sender, disabled ----

    @Test
    void theRealSenderSendsNothingWhileItIsDisabled() throws Exception {
        AtomicInteger requests = new AtomicInteger();
        HttpServer expo = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        expo.createContext("/", exchange -> {
            requests.incrementAndGet();
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        expo.start();
        try {
            String url = "http://127.0.0.1:" + expo.getAddress().getPort() + "/send";
            try (Harness h = Harness.start(Settings.withoutEscalation().withPush(new HttpExpoPushSender(false, url, null)))) {
                register(h, h.arta(), ARTA_TOKEN, "a");
                callAt(h, 3);
                Thread.sleep(500);
                assertEquals(0, requests.get());
            }
            // the same wiring, enabled, does reach the (fake) Expo
            try (Harness h = Harness.start(Settings.withoutEscalation().withPush(new HttpExpoPushSender(true, url, null)))) {
                register(h, h.arta(), ARTA_TOKEN, "a");
                callAt(h, 3);
                Harness.await("the request to Expo", 5000, () -> requests.get() == 1);
            }
        } finally {
            expo.stop(0);
        }
    }
}
