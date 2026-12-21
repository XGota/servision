package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.StationSyncIT.BILL;
import static ks.servision.backend.StationSyncIT.SYNC;
import static ks.servision.backend.StationSyncIT.event;
import static ks.servision.backend.StationSyncIT.obj;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.UUID;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Station sync: text the database cannot hold and times that cannot be right are refused and logged, never a 500. */
class StationSyncSanityIT {
    Harness h;
    String station;
    String stationId;

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
        JsonNode paired = StationIT.pair(h, "Bar");
        station = paired.get("token").asText();
        stationId = paired.get("stationId").asText();
    }

    @AfterEach
    void stop() {
        h.close();
    }

    private ObjectNode opened(int seq) {
        return event(seq, "bill.opened", obj().put("billId", UUID.randomUUID().toString()).put("kind", "table"));
    }

    /** The bad event is event 1 of a batch of two: it is refused with {@code code}, the next one applies. */
    private void refusedThenApplied(ObjectNode bad, String code, String field) throws Exception {
        Resp r = h.post(station, SYNC, StationSyncIT.batch(bad, opened(2)));
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals(1, r.body().get("refused").asInt());
        assertEquals(1, r.body().get("applied").asInt());
        assertEquals(2, r.body().get("lastSeq").asInt());
        assertEquals("refused", r.body().at("/results/0/status").asText());
        assertEquals(code, r.body().at("/results/0/code").asText());
        assertEquals(field, r.body().at("/results/0/field").asText());
        assertEquals("applied", r.body().at("/results/1/status").asText());
        assertEquals(2, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        assertEquals(code + " " + field, h.strings("select refusal_code || ' ' || refusal_field from station_event where status = 'refused'").get(0));
        assertEquals(2, h.count("select count(*) from station_event"));

        // sent again: answered as before, not evaluated again
        Resp again = h.post(station, SYNC, StationSyncIT.batch(bad));
        assertEquals(200, again.status(), String.valueOf(again.body()));
        assertEquals(true, again.body().at("/results/0/repeated").asBoolean());
    }

    @Test
    void aNulInTheDataIsRefused() throws Exception {
        refusedThenApplied(event(1, "bill.opened", obj().put("billId", BILL).put("kind", "ta\u0000ble")), "invalid_text", "data");
    }

    @Test
    void aNulInAnUnusedDataKeyIsRefused() throws Exception {
        ObjectNode data = obj().put("billId", BILL).put("kind", "table");
        data.putArray("nested").addObject().put("k\u0000ey", "v");
        refusedThenApplied(event(1, "bill.opened", data), "invalid_text", "data");
    }

    @Test
    void aNulInAnUnusedEnvelopeKeyIsRefused() throws Exception {
        ObjectNode bad = opened(1);
        bad.put("extra\u0000", "x");
        refusedThenApplied(bad, "invalid_text", "envelope");
        ObjectNode bad2 = opened(3);
        bad2.put("note", "a\u0000b");
        Resp r = h.post(station, SYNC, StationSyncIT.batch(bad2));
        assertEquals("invalid_text", r.body().at("/results/0/code").asText());
    }

    @Test
    void aNulInTheTypeOrTheTimeIsRefused() throws Exception {
        Resp r = h.post(station, SYNC, StationSyncIT.batch(event(1, "bill.\u0000x", obj()), opened(2)));
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals("invalid_text", r.body().at("/results/0/code").asText());
        ObjectNode t = opened(3).put("occurredAt", "2026-10-31T10:00:00\u0000Z");
        Resp r2 = h.post(station, SYNC, StationSyncIT.batch(t));
        assertEquals(200, r2.status(), String.valueOf(r2.body()));
        assertEquals("invalid_text", r2.body().at("/results/0/code").asText());
        assertEquals(3, r2.body().get("lastSeq").asInt());
    }

    private static ObjectNode nested(int depth, String leafKey, String leafValue) {
        ObjectNode leaf = obj().put(leafKey, leafValue);
        ObjectNode top = leaf;
        for (int i = 0; i < depth; i++) top = obj().set("a", top);
        return top;
    }

    @Test
    void deepNestingWithoutNulIsQuickAndAppliesNormally() throws Exception {
        ObjectNode data = obj().put("billId", UUID.randomUUID().toString()).put("kind", "table");
        data.set("extra", nested(200, "k", "v"));
        long start = System.nanoTime();
        Resp r = h.post(station, SYNC, StationSyncIT.batch(event(1, "bill.opened", data), opened(2)));
        long ms = (System.nanoTime() - start) / 1_000_000;
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals(2, r.body().get("applied").asInt());
        assertTrue(ms < 1000, "took " + ms + " ms");
    }

    @Test
    void aNulDeepInTheDataIsRefused() throws Exception {
        ObjectNode data = obj().put("billId", UUID.randomUUID().toString()).put("kind", "table");
        data.set("extra", nested(200, "k", "v\u0000"));
        refusedThenApplied(event(1, "bill.opened", data), "invalid_text", "data");
    }

    @Test
    void aTypeOfNulsOnlyIsRefusedNotRejected() throws Exception {
        Resp r = h.post(station, SYNC, StationSyncIT.batch(event(1, "\u0000\u0000", obj()), opened(2)));
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals("invalid_text", r.body().at("/results/0/code").asText());
        assertEquals("applied", r.body().at("/results/1/status").asText());
    }

    @Test
    void aYearFarInTheFutureIsRefused() throws Exception {
        refusedThenApplied(opened(1).put("occurredAt", "+99999-01-01T00:00:00Z"), "invalid_timestamp", "occurredAt");
    }

    @Test
    void aYearWithFiveDigitsAndNoSignIsRefused() throws Exception {
        refusedThenApplied(opened(1).put("occurredAt", "99999-01-01T00:00:00Z"), "invalid_timestamp", "occurredAt");
    }

    @Test
    void aYearBefore2000IsRefused() throws Exception {
        refusedThenApplied(opened(1).put("occurredAt", "1970-01-01T00:00:00Z"), "invalid_timestamp", "occurredAt");
    }

    @Test
    void aTimeInTheDataOutsideTheRangeIsRefusedAsAField() throws Exception {
        ObjectNode line = event(1, "bill.line_sent", obj().put("lineId", UUID.randomUUID().toString()).put("sentAt", "1970-01-01T00:00:00Z"));
        Resp r = h.post(station, SYNC, StationSyncIT.batch(line, opened(2)));
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals("invalid_field", r.body().at("/results/0/code").asText());
        assertEquals("sentAt", r.body().at("/results/0/field").asText());
        assertEquals("applied", r.body().at("/results/1/status").asText());
    }

    @Test
    void garbageInTheTimeIsStillAnUnreadableEnvelope() throws Exception {
        Resp r = h.post(station, SYNC, StationSyncIT.batch(opened(1).put("occurredAt", "yesterday")));
        assertEquals(422, r.status());
        assertEquals(0, h.count("select count(*) from station_event"));
    }
}
