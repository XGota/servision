package ks.servision.backend;

import static ks.servision.backend.Harness.OTHER_VENUE;
import static ks.servision.backend.Harness.VENUE;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.UUID;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Station sync: in-order apply, idempotence by event id, gaps rejected atomically, who may sync, and what a station reads down. */
class StationSyncIT {
    static final String SYNC = "/api/venues/" + VENUE + "/sync/events";
    static final String BILL = "00000000-0000-4000-8000-00000000b111";
    static final String LINE = "00000000-0000-4000-8000-00000000b121";
    static final String PART1 = "00000000-0000-4000-8000-00000000b131";
    static final String PART2 = "00000000-0000-4000-8000-00000000b132";
    static final String SALE = "00000000-0000-4000-8000-00000000b141";
    static final String RETURN = "00000000-0000-4000-8000-00000000b142";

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

    // ---- building events ----

    static ObjectNode event(int seq, String type, ObjectNode data) {
        return Json.MAPPER.createObjectNode()
                .put("id", UUID.randomUUID().toString()).put("seq", seq).put("type", type)
                .put("occurredAt", "2026-10-31T10:00:" + String.format("%02d", seq % 60) + "Z").set("data", data);
    }

    static ObjectNode obj() {
        return Json.MAPPER.createObjectNode();
    }

    static String batch(ObjectNode... events) {
        ObjectNode root = Json.MAPPER.createObjectNode();
        ArrayNode list = root.putArray("events");
        for (ObjectNode e : events) list.add(e);
        return root.toString();
    }

    Resp sync(String token, ObjectNode... events) throws Exception {
        return h.post(token, SYNC, batch(events));
    }

    /** A realistic first batch: a table bill with one line, split in two, both paid, a sale receipt for part 1. */
    ObjectNode[] firstBatch() {
        ObjectNode names = obj().put("sq", "Makiato").put("en", "Macchiato");
        return new ObjectNode[] {
            event(1, "bill.opened", obj().put("billId", BILL).put("tableId", Harness.tableId(3)).put("kind", "table")),
            event(2, "bill.line_added", obj().put("billId", BILL).put("lineId", LINE).put("qtyMilli", 2000)
                    .put("unitPriceE4", 10000).put("vatLetter", "E").set("nameI18n", names)),
            event(3, "bill.line_sent", obj().put("lineId", LINE)),
            splitEvent(4),
            event(5, "payment.taken", obj().put("paymentId", UUID.randomUUID().toString()).put("billPartId", PART1)
                    .put("method", "cash").put("amountMinor", 1000).put("tenderedMinor", 2000).put("changeMinor", 1000)),
            event(6, "fiscal.receipt_signed", receipt(SALE, PART1, "sale", null, "C-1", "NUIKF0001")),
        };
    }

    static ObjectNode splitEvent(int seq) {
        ObjectNode e = obj().put("billId", BILL);
        ArrayNode parts = e.putArray("parts");
        parts.addObject().put("partId", PART1).put("partNo", 1).put("split", "by_item").put("totalMinor", 1000);
        parts.addObject().put("partId", PART2).put("partNo", 2).put("split", "by_item").put("totalMinor", 1000);
        return event(seq, "bill.split", e);
    }

    static ObjectNode receipt(String id, String part, String type, String reference, String coupon, String no) {
        ObjectNode r = obj().put("receiptId", id).put("billPartId", part).put("type", type).put("couponId", coupon)
                .put("receiptNo", no).put("totalMinor", 1000).put("payloadB64", "AQIDBAUG").put("signature", "c2ln")
                .put("issuedOffline", true);
        if (reference != null) r.put("referenceReceiptId", reference);
        r.putArray("taxGroups").addObject().put("letter", "E").put("baseMinor", 847).put("vatMinor", 153);
        return r;
    }

    long count(String table) throws Exception {
        return h.count("select count(*) from " + table);
    }

    // ---- apply ----

    @Test
    void appliesABatchInOrderInOneTransaction() throws Exception {
        Resp r = sync(station, firstBatch());
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals(6, r.body().get("applied").asInt());
        assertEquals(0, r.body().get("skipped").asInt());
        assertEquals(6, r.body().get("lastSeq").asInt());
        assertEquals("applied", r.body().at("/results/5/status").asText());

        assertEquals(1, count("bill"));
        assertEquals("paying", h.strings("select status from bill").get(0));
        assertEquals("sent", h.strings("select status from bill_line").get(0));
        assertEquals(2, count("bill_part"));
        assertEquals("cash 1000 2000 1000", h.strings("select method || ' ' || amount_minor || ' ' || tendered_minor || ' ' || change_minor from payment").get(0));
        assertEquals("sale queued true NUIKF0001", h.strings("select type || ' ' || status || ' ' || issued_offline || ' ' || receipt_no from fiscal_receipt").get(0));
        assertEquals(6, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        assertEquals(6, count("station_event"));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'station.sync' and venue_id = ?::uuid", VENUE));

        // the second part is paid, the receipt goes out, a return corrects it, a shift opens and closes
        String shift = UUID.randomUUID().toString();
        Resp next = sync(station,
                event(7, "payment.taken", obj().put("paymentId", UUID.randomUUID().toString()).put("billPartId", PART2)
                        .put("method", "card").put("amountMinor", 1000).put("tipMinor", 100).put("terminalRef", "T-77")),
                event(8, "fiscal.receipt_sent", obj().put("receiptId", SALE).put("transactionNo", "TX-1")),
                event(9, "fiscal.receipt_signed", receipt(RETURN, PART1, "return", SALE, "C-2", "NUIKF0002")),
                event(10, "fiscal.receipt_rejected", obj().put("receiptId", RETURN).put("reason", "ATK offline")),
                event(11, "fiscal.offline_started", obj()),
                event(12, "shift.opened", obj().put("shiftId", shift).put("floatMinor", 5000)),
                event(13, "cash.moved", obj().put("shiftId", shift).put("amountMinor", -500)),
                event(14, "shift.closed", obj().put("shiftId", shift).put("expectedCashMinor", 5000).put("countedCashMinor", 4900)));
        assertEquals(200, next.status(), String.valueOf(next.body()));
        assertEquals(8, next.body().get("applied").asInt());
        assertEquals("paid", h.strings("select status from bill").get(0));
        assertEquals("sent TX-1", h.strings("select status || ' ' || transaction_no from fiscal_receipt where id = ?::uuid", SALE).get(0));
        assertEquals("rejected " + SALE, h.strings("select status || ' ' || reference_receipt_id from fiscal_receipt where id = ?::uuid", RETURN).get(0));
        assertEquals(100, h.count("select tip_minor from payment where method = 'card'"));
        assertEquals(-100, h.count("select variance_minor from shift"));

        // owners and waiters of the venue read the bill with everything under it
        for (String token : new String[] {h.owner(), h.arta()}) {
            JsonNode bills = h.get(token, "/api/venues/" + VENUE + "/bills").body();
            assertEquals(1, bills.size());
            JsonNode bill = bills.get(0);
            assertEquals("paid", bill.get("status").asText());
            assertEquals("Macchiato", bill.at("/lines/0/nameI18n/en").asText());
            assertEquals(2, bill.get("parts").size());
            assertEquals("card", bill.at("/parts/1/payments/0/method").asText());
            assertEquals(2, bill.get("receipts").size());
            assertEquals(SALE, bill.at("/receipts/1/referenceReceiptId").asText());
            assertEquals("rejected", bill.at("/receipts/1/status").asText());
            assertEquals("sent", bill.at("/receipts/0/status").asText());
        }
        assertEquals(0, h.get(h.owner(), "/api/venues/" + VENUE + "/bills?status=open").body().size());
        assertEquals(400, h.get(h.owner(), "/api/venues/" + VENUE + "/bills?status=nope").status());
    }

    @Test
    void anEventIdThatWasAlreadyAppliedIsSkippedAndSaidSo() throws Exception {
        ObjectNode[] events = firstBatch();
        assertEquals(200, sync(station, events).status());
        long before = count("payment") + count("bill_line") + count("fiscal_receipt");

        // the same batch again, as a station does after a lost answer
        Resp again = sync(station, events);
        assertEquals(200, again.status());
        assertEquals(0, again.body().get("applied").asInt());
        assertEquals(6, again.body().get("skipped").asInt());
        assertEquals("skipped", again.body().at("/results/0/status").asText());
        assertEquals(6, again.body().get("lastSeq").asInt());
        assertEquals(before, count("payment") + count("bill_line") + count("fiscal_receipt"));

        // a resent prefix plus new events: the old ones are skipped and the new ones continue the sequence
        Resp mixed = sync(station, events[5], event(7, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(200, mixed.status(), String.valueOf(mixed.body()));
        assertEquals(1, mixed.body().get("applied").asInt());
        assertEquals(1, mixed.body().get("skipped").asInt());
        assertEquals(7, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'station.sync' and details->>'skipped' = '1'"));
    }

    @Test
    void aGapIsRejectedNamingTheExpectedSequenceAndNothingOfTheBatchIsApplied() throws Exception {
        assertEquals(200, sync(station, firstBatch()[0]).status());
        long bills = count("bill");

        // seq 2 is expected; the batch starts at 2 but skips 3
        Resp gap = sync(station,
                event(2, "bill.line_added", obj().put("billId", BILL).put("lineId", LINE).put("qtyMilli", 1000)
                        .put("unitPriceE4", 100).put("vatLetter", "A").set("nameI18n", obj().put("sq", "Uje"))),
                event(4, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(409, gap.status(), String.valueOf(gap.body()));
        assertEquals("sequence_gap", gap.body().get("error").asText());
        assertEquals(3, gap.body().get("expectedSeq").asInt());
        assertEquals(4, gap.body().get("receivedSeq").asInt());
        assertEquals(1, gap.body().get("index").asInt());
        // the line of the first event of that batch was rolled back with it
        assertEquals(0, count("bill_line"));
        assertEquals(0, count("shift"));
        assertEquals(1, count("station_event"));
        assertEquals(1, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        assertEquals(bills, count("bill"));

        // a first batch that does not start at 1 is a gap too
        Resp late = sync(station, event(3, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(409, late.status());
        assertEquals(2, late.body().get("expectedSeq").asInt());

        // a new event id that reuses a sequence number is refused as well
        Resp reused = sync(station, event(1, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(409, reused.status());
        assertEquals("sequence_conflict", reused.body().get("error").asText());
        assertEquals(2, reused.body().get("expectedSeq").asInt());

        // the right continuation then goes through
        assertEquals(200, sync(station, event(2, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString()))).status());
    }

    @Test
    void anEventTheCloudCannotApplyIsRefusedAndTheLogMovesOn() throws Exception {
        Resp mixed = sync(station, firstBatch()[0],
                event(2, "bill.line_added", obj().put("billId", BILL).put("lineId", LINE).put("qtyMilli", 0)
                        .put("unitPriceE4", 100).put("vatLetter", "A").set("nameI18n", obj().put("sq", "Uje"))),
                event(3, "bill.line_added", obj().put("billId", BILL).put("lineId", LINE).put("qtyMilli", 1000)
                        .put("unitPriceE4", 100).put("vatLetter", "A").set("nameI18n", obj().put("sq", "Uje"))));
        assertEquals(200, mixed.status(), String.valueOf(mixed.body()));
        assertEquals(2, mixed.body().get("applied").asInt());
        assertEquals(1, mixed.body().get("refused").asInt());
        assertEquals(3, mixed.body().get("lastSeq").asInt());
        assertEquals("refused", mixed.body().at("/results/1/status").asText());
        assertEquals("invalid_field", mixed.body().at("/results/1/code").asText());
        assertEquals("qtyMilli", mixed.body().at("/results/1/field").asText());
        assertEquals("applied", mixed.body().at("/results/2/status").asText());
        // the events around it stand; the refused one left no row but is in the log with its reason
        assertEquals(1, count("bill"));
        assertEquals(1, count("bill_line"));
        assertEquals(3, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        assertEquals("refused invalid_field qtyMilli", h.strings("select status || ' ' || refusal_code || ' ' || refusal_field"
                + " from station_event where status = 'refused'").get(0));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'station.sync' and details->>'refused' = '1'"));

        // an unknown type (a newer station), a return that corrects nothing, a sale that corrects something
        Resp more = sync(station, event(4, "bill.exploded", obj()),
                event(5, "fiscal.receipt_signed", receipt(RETURN, null, "return", null, "C-9", "N9")),
                event(6, "fiscal.receipt_signed", receipt(SALE, null, "bogus", null, "C-10", "N10")));
        assertEquals(200, more.status(), String.valueOf(more.body()));
        assertEquals(3, more.body().get("refused").asInt());
        assertEquals("unknown_event_type", more.body().at("/results/0/code").asText());
        assertEquals("referenceReceiptId", more.body().at("/results/1/field").asText());
        assertEquals("type", more.body().at("/results/2/field").asText());
        assertEquals(6, more.body().get("lastSeq").asInt());
        assertEquals(0, count("fiscal_receipt"));

        // only an unreadable request is refused whole
        assertEquals(400, h.post(station, SYNC, "{}").status());
        assertEquals(422, h.post(station, SYNC, "{\"events\":[]}").status());
        Resp noId = h.post(station, SYNC, "{\"events\":[{\"seq\":7,\"type\":\"cash.moved\",\"occurredAt\":\"2026-10-31T10:00:00Z\",\"data\":{}}]}");
        assertEquals(422, noId.status());
        assertEquals("id", noId.body().get("field").asText());
        assertEquals(6, h.count("select last_event_seq from station where id = ?::uuid", stationId));
    }

    @Test
    void aRepeatedBillOpenedAndADoubleShiftClosedAreRefusedWithoutBlockingTheStation() throws Exception {
        String shift = UUID.randomUUID().toString();
        ObjectNode close = obj().put("shiftId", shift).put("expectedCashMinor", 100).put("countedCashMinor", 100);
        Resp r = sync(station, open(1), open(2), event(3, "shift.opened", obj().put("shiftId", shift)),
                event(4, "shift.closed", close), event(5, "shift.closed", close.deepCopy()),
                event(6, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals(4, r.body().get("applied").asInt());
        assertEquals(2, r.body().get("refused").asInt());
        assertEquals("already_exists", r.body().at("/results/1/code").asText());
        assertEquals("invalid_field", r.body().at("/results/4/code").asText());
        assertEquals("shiftId", r.body().at("/results/4/field").asText());
        assertEquals(6, r.body().get("lastSeq").asInt());
        assertEquals(1, count("bill"));
        assertEquals(2, count("shift"));
        // and the next batch carries on from 7
        assertEquals(200, sync(station, event(7, "cash.moved", obj())).status());
    }

    @Test
    void aPaymentFollowedByARefusedReSplitDoesNotBlockLaterEvents() throws Exception {
        assertEquals(200, sync(station, open(1), split(2, PART1, "1", "500", PART2, "2", "500"), pay(3, PART2, 500)).status());
        ObjectNode drop = split(4, PART1, "1", "1000");
        Resp refused = sync(station, drop, event(5, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(200, refused.status(), String.valueOf(refused.body()));
        assertEquals("refused", refused.body().at("/results/0/status").asText());
        assertEquals("part_has_payment", refused.body().at("/results/0/code").asText());
        assertEquals("parts", refused.body().at("/results/0/field").asText());
        assertEquals("applied", refused.body().at("/results/1/status").asText());
        assertEquals(2, count("bill_part"));
        assertEquals(5, h.count("select last_event_seq from station where id = ?::uuid", stationId));
    }

    @Test
    void aRefusedEventResentIdenticallyIsReportedAgainAndNotReEvaluated() throws Exception {
        ObjectNode payment = pay(1, PART1, 500);
        Resp first = sync(station, payment);
        assertEquals("refused", first.body().at("/results/0/status").asText());
        assertEquals("billPartId", first.body().at("/results/0/field").asText());
        // the part appears afterwards; the refused event is not evaluated again
        assertEquals(200, sync(station, open(2), split(3, PART1, "1", "500")).status());
        Resp again = sync(station, payment);
        assertEquals(200, again.status());
        assertEquals("refused", again.body().at("/results/0/status").asText());
        assertEquals(true, again.body().at("/results/0/repeated").asBoolean());
        assertEquals("billPartId", again.body().at("/results/0/field").asText());
        assertEquals(0, count("payment"));
        assertEquals(3, again.body().get("lastSeq").asInt());
        // the same id as a different event is still a conflict
        ObjectNode other = payment.deepCopy().put("type", "cash.moved");
        assertEquals(409, sync(station, other).status());
    }

    @Test
    void refusedEventsShowUpAsAdminIncidents() throws Exception {
        assertEquals(200, sync(station, pay(1, PART1, 500)).status());
        JsonNode incidents = h.get(h.admin(), "/api/admin/incidents").body();
        JsonNode refused = null;
        for (JsonNode i : incidents) if (i.get("kind").asText().equals("sync_event_refused")) refused = i;
        assertTrue(refused != null, String.valueOf(incidents));
        assertEquals(VENUE, refused.get("venueId").asText());
        assertEquals(stationId, refused.at("/details/stationId").asText());
        assertEquals("payment.taken", refused.at("/details/type").asText());
        assertEquals("invalid_field", refused.at("/details/code").asText());
        assertEquals("billPartId", refused.at("/details/field").asText());
        assertEquals(1, refused.at("/details/seq").asInt());
    }

    // ---- who may sync ----

    @Test
    void onlyAStationOfTheVenueMaySync() throws Exception {
        String body = batch(event(1, "shift.opened", obj().put("shiftId", UUID.randomUUID().toString())));
        assertEquals(401, h.post(SYNC, body).status());
        assertEquals(401, h.post("not-a-token", SYNC, body).status());
        assertEquals(403, h.post(h.owner(), SYNC, body).status());
        assertEquals(403, h.post(h.manager("4321"), SYNC, body).status());
        assertEquals(403, h.post(h.arta(), SYNC, body).status());

        // another venue's owner and another venue's station
        String otherOwner = h.otherOwner();
        assertEquals(403, h.post(otherOwner, SYNC, body).status());
        String code = h.post(otherOwner, "/api/venues/" + OTHER_VENUE + "/stations/pairing-codes", "").body().get("code").asText();
        JsonNode other = h.post("/api/stations/pair", StationIT.pairBody(code, StationIT.pem(StationIT.der()), "Other bar")).body();
        String otherStation = other.get("token").asText();
        assertEquals(403, h.post(otherStation, SYNC, body).status());
        assertEquals(0, count("station_event"));

        // that station syncs its own venue, and cannot touch this venue's bills through a reference
        String otherPath = "/api/venues/" + OTHER_VENUE + "/sync/events";
        assertEquals(200, h.post(otherStation, otherPath, body).status());
        assertEquals(200, sync(station, firstBatch()[0]).status());
        Resp foreign = h.post(otherStation, otherPath, batch(event(2, "bill.line_added", obj().put("billId", BILL)
                .put("lineId", LINE).put("qtyMilli", 1000).put("unitPriceE4", 100).put("vatLetter", "A")
                .set("nameI18n", obj().put("sq", "Uje")))));
        // not this station's venue's bill: the event is refused (and recorded), the line is not written
        assertEquals(200, foreign.status());
        assertEquals("refused", foreign.body().at("/results/0/status").asText());
        assertEquals("billId", foreign.body().at("/results/0/field").asText());
        assertEquals(0, count("bill_line"));

        // the two stations count their own sequences
        assertEquals(1, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        // (the other one sent a shift and then a refused line: two events in its log)
        assertEquals(2, h.count("select last_event_seq from station where id <> ?::uuid and venue_id = ?::uuid", stationId, OTHER_VENUE));

        // a revoked station is out
        assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/stations/" + stationId + "/revoke", "").status());
        assertEquals(401, sync(station, event(2, "cash.moved", obj())).status());
    }

    @Test
    void aStationSessionWithoutAStationRowIsRefused() throws Exception {
        String bare = h.auth.issueSession(null, "station", UUID.fromString(VENUE), false, java.time.Duration.ofDays(1));
        assertEquals(403, h.post(bare, SYNC, batch(event(1, "cash.moved", obj()))).status());
    }

    // ---- down ----

    @Test
    void aStationReadsConfigMenuAndTablesAndHearsWhenTheyChange() throws Exception {
        Resp config = h.get(station, "/api/venues/" + VENUE + "/config");
        assertEquals(200, config.status());
        assertEquals("Kafe Liria", config.body().get("name").asText());
        assertEquals("EUR", config.body().get("currency").asText());
        assertEquals("sq", config.body().at("/languages/0").asText());
        assertFalse(config.body().has("staffCode"));
        assertTrue(h.get(station, "/api/venues/" + VENUE + "/menu").body().get("categories").size() > 0);
        assertEquals(8, h.get(station, "/api/venues/" + VENUE + "/tables").body().size());
        assertEquals(403, h.get(station, "/api/venues/" + OTHER_VENUE + "/config").status());
        assertEquals(403, h.get(station, "/api/venues/" + VENUE + "/bills").status());

        try (WsClient ws = WsClient.authed(h.base, VENUE, station)) {
            String category = h.get(h.owner(), "/api/venues/" + VENUE + "/menu").body().at("/categories/0/id").asText();
            assertEquals(201, h.post(h.owner(), "/api/venues/" + VENUE + "/menu/items",
                    "{\"categoryId\":\"" + category + "\",\"nameSq\":\"Çaj\",\"priceE4\":8000,\"vatLetter\":\"E\"}").status());
            ws.await(WsClient.type("menu.changed"));
            assertEquals(200, h.put(h.owner(), "/api/venues/" + VENUE + "/settings", "{\"tableAlertMinutes\":20}").status());
            ws.await(WsClient.type("config.changed"));
            assertEquals(20, h.get(station, "/api/venues/" + VENUE + "/config").body().get("tableAlertMinutes").asInt());
            // a failed write publishes nothing
            assertEquals(422, h.post(h.owner(), "/api/venues/" + VENUE + "/menu/items", "{\"nameSq\":\"x\"}").status());
            Thread.sleep(200);
            assertTrue(ws.messages.stream().noneMatch(m -> m.path("type").asText().equals("menu.changed")));
        }
    }

    // ---- re-splitting a bill ----

    static final String P3 = "00000000-0000-4000-8000-00000000b133";

    static ObjectNode split(int seq, String... partIdNoTotal) {
        ObjectNode e = obj().put("billId", BILL);
        ArrayNode parts = e.putArray("parts");
        for (int i = 0; i < partIdNoTotal.length; i += 3) {
            parts.addObject().put("partId", partIdNoTotal[i]).put("partNo", Integer.parseInt(partIdNoTotal[i + 1]))
                    .put("split", "equal").put("totalMinor", Integer.parseInt(partIdNoTotal[i + 2]));
        }
        return event(seq, "bill.split", e);
    }

    static ObjectNode pay(int seq, String part, int amount) {
        return event(seq, "payment.taken", obj().put("paymentId", UUID.randomUUID().toString()).put("billPartId", part)
                .put("method", "cash").put("amountMinor", amount));
    }

    ObjectNode open(int seq) {
        return event(seq, "bill.opened", obj().put("billId", BILL).put("kind", "counter"));
    }

    @Test
    void aSplitReplacesTheBillsSplitAndTheBillCanStillBePaid() throws Exception {
        assertEquals(200, sync(station, open(1), split(2, PART1, "1", "400", PART2, "2", "300", P3, "3", "300")).status());
        assertEquals(3, count("bill_part"));
        // re-split as one whole part reusing P1: P2 and P3 go, and paying P1 in full pays the bill
        Resp whole = sync(station, split(3, PART1, "1", "1000"), pay(4, PART1, 1000));
        assertEquals(200, whole.status(), String.valueOf(whole.body()));
        assertEquals(1, count("bill_part"));
        assertEquals("paid", h.strings("select status from bill").get(0));
        assertEquals(1, h.count("select count(*) from bill where closed_at is not null"));
    }

    @Test
    void aReSplitWithNewPartIdsAndTheSameNumbersDoesNotStickTheStation() throws Exception {
        assertEquals(200, sync(station, open(1), split(2, PART1, "1", "500", PART2, "2", "500")).status());
        String a = "00000000-0000-4000-8000-00000000b151";
        String b = "00000000-0000-4000-8000-00000000b152";
        Resp again = sync(station, split(3, a, "1", "600", b, "2", "400"));
        assertEquals(200, again.status(), String.valueOf(again.body()));
        assertEquals(List.of("1", "2"), h.strings("select part_no::text from bill_part order by part_no"));
        assertEquals(0, h.count("select count(*) from bill_part where id in (?::uuid, ?::uuid)", PART1, PART2));
        assertEquals(3, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        // kept parts may swap numbers within one event
        assertEquals(200, sync(station, split(4, a, "2", "600", b, "1", "400")).status());
        assertEquals("2", h.strings("select part_no::text from bill_part where id = ?::uuid", a).get(0));
        // a duplicate number in one split is refused (and nothing of it kept); the log moves on
        Resp dup = sync(station, split(5, a, "1", "600", b, "1", "400"));
        assertEquals(200, dup.status());
        assertEquals("refused", dup.body().at("/results/0/status").asText());
        assertEquals("already_exists", dup.body().at("/results/0/code").asText());
        assertEquals("2", h.strings("select part_no::text from bill_part where id = ?::uuid", a).get(0));
        assertEquals(5, h.count("select last_event_seq from station where id = ?::uuid", stationId));
    }

    @Test
    void aReSplitMayNotDropAPartThatWasPaidOrHasAReceipt() throws Exception {
        assertEquals(200, sync(station, open(1), split(2, PART1, "1", "500", PART2, "2", "500"), pay(3, PART2, 500)).status());
        Resp paid = sync(station, split(4, PART1, "1", "1000"));
        assertEquals(200, paid.status(), String.valueOf(paid.body()));
        assertEquals("refused", paid.body().at("/results/0/status").asText());
        assertEquals("part_has_payment", paid.body().at("/results/0/code").asText());
        assertEquals("parts", paid.body().at("/results/0/field").asText());
        assertEquals(2, count("bill_part"));
        assertEquals(4, h.count("select last_event_seq from station where id = ?::uuid", stationId));

        // a part with only a receipt is final too; the receipt before it in the batch stands
        Resp receipt = sync(station, event(5, "fiscal.receipt_signed", receipt(SALE, PART1, "sale", null, "C-5", "N5")),
                split(6, PART2, "1", "1000"));
        assertEquals(200, receipt.status());
        assertEquals("applied", receipt.body().at("/results/0/status").asText());
        assertEquals("part_has_receipt", receipt.body().at("/results/1/code").asText());
        assertEquals(1, count("fiscal_receipt"));
        // and the station carries on: keeping both parts is fine at the next sequence number
        assertEquals(200, sync(station, split(7, PART1, "1", "400", PART2, "2", "600")).status());
        assertEquals(7, h.count("select last_event_seq from station where id = ?::uuid", stationId));
    }

    @Test
    void aReceiptOnlyBlocksDroppingItsPart() throws Exception {
        assertEquals(200, sync(station, open(1), split(2, PART1, "1", "500", PART2, "2", "500"),
                event(3, "fiscal.receipt_signed", receipt(SALE, PART1, "sale", null, "C-5", "N5"))).status());
        Resp r = sync(station, split(4, PART2, "1", "1000"));
        assertEquals("part_has_receipt", r.body().at("/results/0/code").asText());
        assertEquals(2, count("bill_part"));
    }

    // ---- event id reuse ----

    @Test
    void anEventIdReusedForAnotherEventIsAConflictNotASkip() throws Exception {
        ObjectNode first = event(1, "bill.opened", obj().put("billId", BILL).put("kind", "table"));
        assertEquals(200, sync(station, first).status());

        // identical resend, keys in another order: skipped
        ObjectNode same = first.deepCopy();
        same.set("data", obj().put("kind", "table").put("billId", BILL));
        Resp ok = sync(station, same);
        assertEquals(200, ok.status(), String.valueOf(ok.body()));
        assertEquals(1, ok.body().get("skipped").asInt());

        ObjectNode otherSeq = first.deepCopy().put("seq", 2);
        ObjectNode otherType = first.deepCopy().put("type", "shift.opened");
        ObjectNode otherData = first.deepCopy();
        otherData.set("data", obj().put("billId", BILL).put("kind", "counter"));
        ObjectNode otherTime = first.deepCopy().put("occurredAt", "2026-10-31T11:00:00Z");
        for (ObjectNode changed : new ObjectNode[] {otherSeq, otherType, otherData, otherTime}) {
            Resp r = sync(station, event(2, "cash.moved", obj()), changed);
            assertEquals(409, r.status(), changed.toString());
            assertEquals("event_id_conflict", r.body().get("error").asText());
            assertEquals(first.get("id").asText(), r.body().get("eventId").asText());
            assertEquals(1, r.body().get("index").asInt());
            assertEquals(1, r.body().get("appliedSeq").asInt());
            // the event before it in that batch was rolled back
            assertEquals(1, count("station_event"));
            assertEquals(1, h.count("select last_event_seq from station where id = ?::uuid", stationId));
        }
    }

    // ---- receipts that belong to a bill but not to a part ----

    @Test
    void aReceiptWithOnlyABillIdIsListedUnderTheBill() throws Exception {
        ObjectNode r = receipt(SALE, null, "sale", null, "C-7", "N7");
        r.put("billId", BILL);
        assertEquals(200, sync(station, open(1), event(2, "fiscal.receipt_signed", r)).status());
        JsonNode bill = h.get(h.owner(), "/api/venues/" + VENUE + "/bills").body().get(0);
        assertEquals(0, bill.get("parts").size());
        assertEquals(1, bill.get("receipts").size());
        assertEquals(SALE, bill.at("/receipts/0/id").asText());
        // a receipt for a part names that part's bill; another bill id is refused
        String second = "00000000-0000-4000-8000-00000000b112";
        ObjectNode wrong = receipt(RETURN, PART1, "sale", null, "C-8", "N8");
        wrong.put("billId", second);
        Resp mismatch = sync(station, event(3, "bill.opened", obj().put("billId", second).put("kind", "counter")),
                split(4, PART1, "1", "100"), event(5, "fiscal.receipt_signed", wrong));
        assertEquals(200, mismatch.status(), String.valueOf(mismatch.body()));
        assertEquals("applied", mismatch.body().at("/results/0/status").asText());
        assertEquals("refused", mismatch.body().at("/results/2/status").asText());
        assertEquals("billId", mismatch.body().at("/results/2/field").asText());
        assertEquals(1, count("fiscal_receipt"));
    }
}
