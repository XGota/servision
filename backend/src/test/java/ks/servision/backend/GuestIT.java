package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Guest QR API: the token is the capability. Seeded tables: T1 free, T2 ordered, T3 attended, T4 seated, ... */
class GuestIT {
    static final String MAKIATO = "00000000-0000-4000-8000-000000000401"; // 1,00 EUR
    static final String UJE = "00000000-0000-4000-8000-000000000404"; // 0,60 EUR

    Harness h;
    TestClock clock;

    @BeforeEach
    void start() throws Exception {
        clock = new TestClock();
        h = Harness.start(Settings.withoutEscalation().withRateLimitClock(clock));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    static String order(String... itemAndQty) {
        List<String> lines = new ArrayList<>();
        for (int i = 0; i < itemAndQty.length; i += 2) {
            lines.add("{\"menuItemId\":\"" + itemAndQty[i] + "\",\"quantity\":" + itemAndQty[i + 1] + "}");
        }
        return "{\"lines\":[" + String.join(",", lines) + "]}";
    }

    List<JsonNode> tasks(String statuses) throws Exception {
        List<JsonNode> out = new ArrayList<>();
        h.get(h.owner(), "/api/venues/" + VENUE + "/tasks?status=" + statuses).body().forEach(out::add);
        return out;
    }

    @Test
    void guestViewShowsVenueTableAndMenu() throws Exception {
        Resp r = h.get("/api/guest/" + token(4));
        assertEquals(200, r.status());
        assertEquals("Kafe Liria", r.body().get("venue").get("name").asText());
        assertEquals("EUR", r.body().get("venue").get("currency").asText());
        assertEquals("T4", r.body().get("table").get("name").asText());
        JsonNode menu = r.body().get("menu");
        assertEquals(2, menu.size());
        assertEquals("Kafe", menu.get(0).get("name").asText());
        assertEquals(3, menu.get(0).get("items").size());
        JsonNode makiato = menu.get(0).get("items").get(0);
        assertEquals(MAKIATO, makiato.get("id").asText());
        assertEquals("Makiato", makiato.get("name").asText());
        assertEquals(10000, makiato.get("priceE4").asLong());
        assertEquals("E", makiato.get("vatLetter").asText());
        assertEquals("Pije", menu.get(1).get("name").asText());
    }

    @Test
    void unknownTokenIs404ForEveryGuestEndpoint() throws Exception {
        assertEquals(404, h.get("/api/guest/nope").status());
        assertEquals("table_not_found", h.get("/api/guest/nope").body().get("error").asText());
        assertEquals(404, h.post("/api/guest/nope/orders", order(MAKIATO, "1")).status());
        assertEquals(404, h.post("/api/guest/nope/call", "").status());
        assertEquals(404, h.post("/api/guest/nope/bill", "").status());
        // a table id is not a token
        assertEquals(404, h.get("/api/guest/" + tableId(4)).status());
        assertEquals(0, h.count("select count(*) from task where created_at > now() - interval '1 minute'"));
    }

    @Test
    void orderOnSeatedTableCreatesTabOrderTaskAndEvents() throws Exception {
        Resp r = h.post("/api/guest/" + token(4) + "/orders", order(MAKIATO, "2", UJE, "1"));
        assertEquals(201, r.status());
        assertEquals(26000, r.body().get("totalE4").asLong());
        assertEquals("ordered", r.body().get("tableState").asText());
        JsonNode task = r.body().get("task");
        assertEquals("confirm_order", task.get("type").asText());
        assertEquals("open", task.get("status").asText());
        // guests get the task's id, type and status only; the rest is for the waiters
        assertEquals("medium", h.strings("select priority from task where id = ?::uuid", task.get("id").asText()).get(0));

        assertEquals("ordered", h.tableState(4));
        assertEquals(List.of("order.placed"), h.eventTypes(4));
        assertEquals("qr", h.strings("select source from table_event where table_id = ?::uuid", tableId(4)).get(0));
        assertEquals(1, h.count("select count(*) from tab where table_id = ?::uuid and status = 'open'", tableId(4)));
        // price and name are snapshotted on the line
        assertEquals(List.of("Makiato|10000|E|2", "Ujë|6000|D|1"),
                h.strings("select name_snapshot || '|' || unit_price_e4_snapshot || '|' || vat_letter || '|' || quantity"
                        + " from order_line order by name_snapshot"));
        assertEquals(1, tasks("open").stream()
                .filter(t -> t.get("id").asText().equals(task.get("id").asText())).count());
    }

    @Test
    void orderOnFreeTableSeatsItFirst() throws Exception {
        Resp r = h.post("/api/guest/" + token(1) + "/orders", order(MAKIATO, "1"));
        assertEquals(201, r.status());
        assertEquals("ordered", h.tableState(1));
        assertEquals(List.of("table.seated", "order.placed"), h.eventTypes(1));
    }

    @Test
    void secondOrderJoinsTheSameTab() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(4) + "/orders", order(MAKIATO, "1")).status());
        Resp second = h.post("/api/guest/" + token(4) + "/orders", order(UJE, "2"));
        assertEquals(201, second.status());
        assertEquals(1, h.count("select count(*) from tab where table_id = ?::uuid", tableId(4)));
        assertEquals(2, h.count("select count(*) from guest_order"));
        assertEquals(List.of("order.placed", "order.placed"), h.eventTypes(4));
        assertEquals("ordered", h.tableState(4));
    }

    @Test
    void invalidOrdersAreRejectedWithoutSideEffects() throws Exception {
        String url = "/api/guest/" + token(4) + "/orders";
        // every request counts towards the rate limit, so move the clock between them
        assertEquals(422, slow(url, order(MAKIATO, "0")).status());
        assertEquals("invalid_quantity", slow(url, order(MAKIATO, "0")).body().get("error").asText());
        assertEquals(422, slow(url, order(MAKIATO, "51")).status());
        assertEquals(422, slow(url, order(MAKIATO, "-1")).status());
        assertEquals(422, slow(url, "{\"lines\":[]}").status());
        assertEquals(422, slow(url, order("00000000-0000-4000-8000-0000000004ff", "1")).status());
        assertEquals(400, slow(url, "not json").status());
        assertEquals(400, slow(url, "{}").status());
        assertEquals(400, slow(url, "{\"lines\":[{\"quantity\":1}]}").status());
        // 50 is the upper bound and is fine
        assertEquals(201, slow(url, order(MAKIATO, "50")).status());
        // only the last one went through
        assertEquals(1, h.count("select count(*) from guest_order"));
        assertEquals(List.of("order.placed"), h.eventTypes(4));
    }

    Resp slow(String url, String body) throws Exception {
        clock.advance(Duration.ofSeconds(13));
        return h.post(url, body);
    }

    @Test
    void menuItemOfAnotherVenueOrUnavailableIs422() throws Exception {
        h.update("insert into venue (id, name) values ('00000000-0000-4000-8000-0000000000a1', 'Other')");
        h.update("insert into menu_category (id, venue_id, name) values"
                + " ('00000000-0000-4000-8000-0000000003a1', '00000000-0000-4000-8000-0000000000a1', 'X')");
        h.update("insert into menu_item (id, venue_id, category_id, name, price_e4, vat_letter) values"
                + " ('00000000-0000-4000-8000-0000000004a1', '00000000-0000-4000-8000-0000000000a1',"
                + " '00000000-0000-4000-8000-0000000003a1', 'Foreign', 100, 'E')");
        h.update("update menu_item set available = false where id = ?::uuid", UJE);
        String url = "/api/guest/" + token(4) + "/orders";
        assertEquals(422, h.post(url, order("00000000-0000-4000-8000-0000000004a1", "1")).status());
        assertEquals(422, h.post(url, order(MAKIATO, "1", UJE, "1")).status());
        assertEquals("seated", h.tableState(4));
        // an unavailable item is also hidden from the guest menu
        assertFalse(h.get("/api/guest/" + token(4)).body().get("menu").get(1).toString().contains("Ujë"));
    }

    @Test
    void callCreatesHighTaskWithoutChangingState() throws Exception {
        Resp r = h.post("/api/guest/" + token(4) + "/call", "");
        assertEquals(201, r.status());
        assertEquals("call", r.body().get("task").get("type").asText());
        assertEquals("high", h.strings("select priority from task where id = ?::uuid", r.body().get("task").get("id").asText()).get(0));
        assertEquals("seated", r.body().get("tableState").asText());
        assertEquals("seated", h.tableState(4));
        assertEquals(List.of("service.call"), h.eventTypes(4));
        // a call on a free table is also a first scan
        assertEquals(201, h.post("/api/guest/" + token(1) + "/call", "{}").status());
        assertEquals("seated", h.tableState(1));
        assertEquals(List.of("table.seated", "service.call"), h.eventTypes(1));
    }

    @Test
    void billMovesOrderedTableToBillRequested() throws Exception {
        Resp r = h.post("/api/guest/" + token(2) + "/bill", "");
        assertEquals(201, r.status());
        assertEquals("bring_bill", r.body().get("task").get("type").asText());
        assertEquals("high", h.strings("select priority from task where id = ?::uuid", r.body().get("task").get("id").asText()).get(0));
        assertEquals("bill_requested", r.body().get("tableState").asText());
        assertEquals("bill_requested", h.tableState(2));
        assertEquals(List.of("service.bill"), h.eventTypes(2));
    }

    @Test
    void billFromSeatedPassesThroughOrderedAndTabFollows() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(4) + "/orders", order(MAKIATO, "1")).status());
        // go back to attended via override so the diagram needs the inferred step
        h.update("update table_state set state = 'attended' where table_id = ?::uuid", tableId(4));
        Resp r = h.post("/api/guest/" + token(4) + "/bill", "");
        assertEquals(201, r.status());
        assertEquals("bill_requested", h.tableState(4));
        assertEquals(List.of("order.placed", "table.state_inferred", "service.bill"), h.eventTypes(4));
        assertEquals("bill_requested", h.strings("select status from tab where table_id = ?::uuid", tableId(4)).get(0));
    }

    @Test
    void secondBillRequestReturnsTheSameTask() throws Exception {
        String first = h.post("/api/guest/" + token(2) + "/bill", "").body().get("task").get("id").asText();
        Resp second = h.post("/api/guest/" + token(2) + "/bill", "");
        assertEquals(201, second.status());
        assertEquals(first, second.body().get("task").get("id").asText());
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'bring_bill'", tableId(2)));
        // T5 is bill_requested with a seeded open bring_bill task
        assertEquals(Harness.TASK_BILL_T5,
                h.post("/api/guest/" + token(5) + "/bill", "").body().get("task").get("id").asText());
    }

    @Test
    void awayTableReturnsToItsPreviousStateWhenAGuestActs() throws Exception {
        // T6 is away, previous attended
        Resp r = h.post("/api/guest/" + token(6) + "/orders", order(MAKIATO, "1"));
        assertEquals(201, r.status());
        assertEquals("ordered", h.tableState(6));
        assertEquals(List.of("table.returned", "order.placed"), h.eventTypes(6));
        assertEquals(0, h.count("select count(*) from table_state where previous_state is not null"));
    }

    @Test
    void tableNeedingClearingRefusesGuestActions() throws Exception {
        // T7 needs_clearing: the visit is over, a photographed QR must not order
        assertEquals(409, h.post("/api/guest/" + token(7) + "/orders", order(MAKIATO, "1")).status());
        assertEquals("table_closed",
                h.post("/api/guest/" + token(7) + "/call", "").body().get("error").asText());
        assertEquals(409, h.post("/api/guest/" + token(7) + "/bill", "").status());
        assertEquals("needs_clearing", h.tableState(7));
        assertEquals(List.of(), h.eventTypes(7));
    }

    @Test
    void sixthActionWithinAMinuteIs429ThenItRecovers() throws Exception {
        for (int i = 0; i < 5; i++) {
            assertEquals(201, h.post("/api/guest/" + token(4) + "/call", "").status(), "action " + (i + 1));
        }
        Resp sixth = h.post("/api/guest/" + token(4) + "/call", "");
        assertEquals(429, sixth.status());
        assertEquals("rate_limited", sixth.body().get("error").asText());
        assertNotNull(sixth.raw().headers().firstValue("Retry-After").orElse(null));
        assertEquals(429, h.post("/api/guest/" + token(4) + "/bill", "").status());
        assertEquals(429, h.post("/api/guest/" + token(4) + "/orders", order(MAKIATO, "1")).status());
        // reads are not actions, and other tokens have their own budget
        assertEquals(200, h.get("/api/guest/" + token(4)).status());
        assertEquals(201, h.post("/api/guest/" + token(3) + "/call", "").status());
        // five tasks, not six
        assertEquals(5, h.count("select count(*) from task where table_id = ?::uuid and type = 'call'", tableId(4)));

        clock.advance(Duration.ofSeconds(61));
        assertEquals(201, h.post("/api/guest/" + token(4) + "/call", "").status());
    }

    @Test
    void qrTokensAreRandomAndUniqueForNewTables() throws Exception {
        h.update("insert into dining_table (venue_id, area_id, label, seats) values (?::uuid,"
                + " '00000000-0000-4000-8000-000000000011', 'T9', 2), (?::uuid,"
                + " '00000000-0000-4000-8000-000000000011', 'T10', 2)", VENUE, VENUE);
        List<String> tokens = h.strings("select qr_token from dining_table where label in ('T9', 'T10')");
        assertEquals(2, tokens.size());
        assertTrue(tokens.get(0).matches("[0-9a-f]{32}"), tokens.get(0));
        assertFalse(tokens.get(0).equals(tokens.get(1)));
        // rotating a token invalidates the old one
        h.update("update dining_table set qr_token = 'rotated' where id = ?::uuid", tableId(4));
        assertEquals(404, h.get("/api/guest/" + token(4)).status());
        assertEquals(200, h.get("/api/guest/rotated").status());
    }
}
