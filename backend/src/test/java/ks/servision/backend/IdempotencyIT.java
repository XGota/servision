package ks.servision.backend;

import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;

import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Idempotency-Key on guest orders, calls and bills: stored per QR token for 24 hours. */
class IdempotencyIT {
    static final String KEY = "6f1c2a3e-8b0d-4e47-9a51-0c2b7d9e1f10";
    Harness h;

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation().withRateLimitClock(new Harness.TestClock()));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    Resp order(int table, String key, String body) throws Exception {
        return h.postWithHeaders("/api/guest/" + token(table) + "/orders", body, "Idempotency-Key", key);
    }

    Resp action(int table, String what, String key) throws Exception {
        return h.postWithHeaders("/api/guest/" + token(table) + "/" + what, "", "Idempotency-Key", key);
    }

    @Test
    void aRetriedOrderReturnsTheOriginalResponseAndWritesNothingMore() throws Exception {
        String body = GuestIT.order(GuestIT.MAKIATO, "2");
        Resp first = order(1, KEY, body);
        assertEquals(201, first.status());
        Resp retry = order(1, KEY, body);
        assertEquals(201, retry.status());
        assertEquals(first.body(), retry.body());
        assertEquals(1, h.count("select count(*) from guest_order"));
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'confirm_order'", tableId(1)));
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'greet'", tableId(1)));
        assertEquals(1, h.count("select count(*) from table_event where table_id = ?::uuid and type = 'order.placed'", tableId(1)));
        // the table has moved on since, but the retry still shows the state of the original answer
        assertEquals("ordered", retry.body().get("tableState").asText());
    }

    @Test
    void theSameKeyWithAnotherCartOrAnotherActionIsAConflict() throws Exception {
        assertEquals(201, order(1, KEY, GuestIT.order(GuestIT.MAKIATO, "1")).status());
        Resp other = order(1, KEY, GuestIT.order(GuestIT.MAKIATO, "2"));
        assertEquals(409, other.status());
        assertEquals("idempotency_conflict", other.body().get("error").asText());
        Resp call = action(1, "call", KEY);
        assertEquals(409, call.status());
        assertEquals("idempotency_conflict", call.body().get("error").asText());
        assertEquals(1, h.count("select count(*) from guest_order"));
        assertEquals(0, h.count("select count(*) from task where type = 'call' and table_id = ?::uuid", tableId(1)));
    }

    @Test
    void aRetriedCallOrBillIsTheSameTaskNotANewOne() throws Exception {
        Resp call = action(3, "call", KEY);
        assertEquals(201, call.status());
        assertEquals(call.body(), action(3, "call", KEY).body());
        assertEquals(2, h.count("select count(*) from task where table_id = ?::uuid and type = 'call'", tableId(3))); // seeded + new

        Resp bill = action(3, "bill", "0b7e3c52-1d4a-4f6b-8a90-3e5d2c1b9a07");
        assertEquals(201, bill.status());
        assertEquals(bill.body(), action(3, "bill", "0b7e3c52-1d4a-4f6b-8a90-3e5d2c1b9a07").body());
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'bring_bill'", tableId(3)));
        // without a key a second call is a second task, as before
        assertEquals(201, h.post("/api/guest/" + token(3) + "/call", "").status());
        assertEquals(3, h.count("select count(*) from task where table_id = ?::uuid and type = 'call'", tableId(3)));
    }

    @Test
    void aKeyBelongsToOneQrToken() throws Exception {
        Resp a = action(3, "call", KEY);
        Resp b = action(8, "call", KEY);
        assertEquals(201, b.status());
        assertNotEquals(a.body().at("/task/id").asText(), b.body().at("/task/id").asText());
        assertEquals(2, h.count("select count(*) from guest_idempotency"));
    }

    @Test
    void aKeyOlderThanADayIsForgotten() throws Exception {
        Resp first = action(3, "call", KEY);
        h.update("update guest_idempotency set created_at = now() - interval '25 hours'");
        Resp again = action(3, "call", KEY);
        assertEquals(201, again.status());
        assertNotEquals(first.body().at("/task/id").asText(), again.body().at("/task/id").asText());
        assertEquals(1, h.count("select count(*) from guest_idempotency"), "the expired row was swept");
        // just inside the window it still answers
        h.update("update guest_idempotency set created_at = now() - interval '23 hours'");
        assertEquals(again.body(), action(3, "call", KEY).body());
    }

    @Test
    void rejectionsAreNotRememberedAndABadKeyIs400() throws Exception {
        String unknown = GuestIT.order("00000000-0000-4000-8000-0000000009ff", "1");
        assertEquals(422, order(1, KEY, unknown).status());
        assertEquals(0, h.count("select count(*) from guest_idempotency"));
        assertEquals(201, order(1, KEY, GuestIT.order(GuestIT.MAKIATO, "1")).status());

        for (String bad : new String[] {"short", "has space in it", "x".repeat(129), "semi;colon-key"}) {
            Resp r = action(3, "call", bad);
            assertEquals(400, r.status(), bad);
            assertEquals("invalid_idempotency_key", r.body().get("error").asText());
        }
        // a closed table still refuses, keyed or not
        assertEquals(409, action(7, "call", KEY).status());
        assertEquals("table_closed", action(7, "call", KEY).body().get("error").asText());
    }

    @Test
    void onlyACanonicalUuidIsAKey() throws Exception {
        String[] bad = {
            "bill-key-0001", "a-plain-string-of-8-or-more", // the earlier free-form keys
            "1-1-1-1-1", // UUID.fromString takes it, the canonical form does not
            "6f1c2a3e8b0d4e479a510c2b7d9e1f10", // no dashes
            "6f1c2a3e-8b0d-4e47-9a51-0c2b7d9e1f1g", // not hex
            "{6f1c2a3e-8b0d-4e47-9a51-0c2b7d9e1f}", // braces, 36 characters
            "6f1c2a3e-8b0d-4e47-9a51-0c2b7d9e1f10-", // one too long
            "6f1c2a3e-8b0d-4e47-9a51-0c2b7d9e1f1", // one too short
        };
        for (int i = 0; i < bad.length; i++) { // two tables, so the 5-a-minute limit stays out of the way
            Resp r = action(i % 2 == 0 ? 3 : 8, "call", bad[i]);
            assertEquals(400, r.status(), bad[i]);
            assertEquals("invalid_idempotency_key", r.body().get("error").asText(), bad[i]);
        }
        assertEquals(0, h.count("select count(*) from guest_idempotency"));
    }

    @Test
    void upperCaseIsTheSameUuidAndSoTheSameKey() throws Exception {
        Resp lower = action(3, "call", KEY);
        assertEquals(201, lower.status());
        Resp upper = action(3, "call", KEY.toUpperCase());
        assertEquals(lower.body(), upper.body());
        assertEquals(1, h.count("select count(*) from guest_idempotency"));
    }
}
