package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.SQLException;
import org.junit.jupiter.api.Test;

/** V7 round trip: a bill with parts and payments, a fiscal receipt and a correction that references it. */
class BillsSchemaIT {
    static final String BILL = "00000000-0000-4000-8000-00000000c111";
    static final String PART1 = "00000000-0000-4000-8000-00000000c131";
    static final String PART2 = "00000000-0000-4000-8000-00000000c132";
    static final String SALE = "00000000-0000-4000-8000-00000000c141";
    static final String RETURN = "00000000-0000-4000-8000-00000000c142";

    static void insertReceipt(Harness h, String id, String station, String part, String type, String reference, String coupon)
            throws SQLException {
        h.update("insert into fiscal_receipt (id, venue_id, station_id, bill_id, bill_part_id, type, reference_receipt_id, coupon_id,"
                + " receipt_no, total_minor, payload_b64, signature, issued_at) values (?::uuid, ?::uuid, ?::uuid, ?::uuid, ?::uuid, ?,"
                + " ?::uuid, ?, 'NUIKF', 1000, 'AQID', 'c2ln', now())", id, VENUE, station, BILL, part, type, reference, coupon);
    }

    @Test
    void aBillWithPartsPaymentsAndAReceiptWithItsCorrectionRoundTrips() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String station = StationIT.pair(h, "Bar").get("stationId").asText();
            h.update("insert into bill (id, venue_id, station_id, table_id, kind, opened_at) values"
                    + " (?::uuid, ?::uuid, ?::uuid, ?::uuid, 'table', now())", BILL, VENUE, station, Harness.tableId(2));
            h.update("insert into bill_line (id, bill_id, name_i18n, qty_milli, unit_price_e4, vat_letter) values"
                    + " (gen_random_uuid(), ?::uuid, '{\"sq\":\"Makiato\"}', 1500, 10000, 'E')", BILL);
            h.update("insert into bill_part (id, bill_id, part_no, split, total_minor) values"
                    + " (?::uuid, ?::uuid, 1, 'equal', 750), (?::uuid, ?::uuid, 2, 'equal', 750)", PART1, BILL, PART2, BILL);
            h.update("insert into payment (id, bill_part_id, method, amount_minor, tendered_minor, change_minor, paid_at) values"
                    + " (gen_random_uuid(), ?::uuid, 'cash', 750, 1000, 250, now())", PART1);
            h.update("insert into payment (id, bill_part_id, method, amount_minor, tip_minor, terminal_ref, paid_at) values"
                    + " (gen_random_uuid(), ?::uuid, 'card', 750, 50, 'T-1', now())", PART2);
            insertReceipt(h, SALE, station, PART1, "sale", null, "COUPON-1");
            insertReceipt(h, RETURN, station, PART1, "return", SALE, "COUPON-2");

            assertEquals("sale COUPON-1 >< return COUPON-2", h.strings("select s.type || ' ' || s.coupon_id || ' >< ' || r.type || ' ' || r.coupon_id"
                    + " from fiscal_receipt r join fiscal_receipt s on s.id = r.reference_receipt_id").get(0));
            assertEquals("1500", h.strings("select sum(amount_minor) from payment p join bill_part bp on bp.id = p.bill_part_id"
                    + " where bp.bill_id = ?::uuid", BILL).get(0));

            // read back through the API as the owner
            JsonNode bill = h.get(h.owner(), "/api/venues/" + VENUE + "/bills").body().get(0);
            assertEquals(BILL, bill.get("id").asText());
            assertEquals(1500, bill.at("/lines/0/qtyMilli").asInt());
            assertEquals(2, bill.get("parts").size());
            assertEquals(250, bill.at("/parts/0/payments/0/changeMinor").asInt());
            assertEquals(50, bill.at("/parts/1/payments/0/tipMinor").asInt());
            assertEquals("return", bill.at("/receipts/1/type").asText());
            assertEquals(SALE, bill.at("/receipts/1/referenceReceiptId").asText());

            // the rules the schema keeps
            assertThrows(SQLException.class, () -> insertReceipt(h, "00000000-0000-4000-8000-00000000c143", station, PART1, "sale", SALE, "C3"));
            assertThrows(SQLException.class, () -> insertReceipt(h, "00000000-0000-4000-8000-00000000c144", station, PART1, "return", null, "C4"));
            assertThrows(SQLException.class, () -> insertReceipt(h, "00000000-0000-4000-8000-00000000c145", station, PART1, "sale", null, "COUPON-1"));
            assertThrows(SQLException.class, () -> h.update("insert into bill_part (id, bill_id, part_no, split, total_minor)"
                    + " values (gen_random_uuid(), ?::uuid, 1, 'whole', 1)", BILL));
            assertThrows(SQLException.class, () -> h.update("insert into payment (id, bill_part_id, method, amount_minor, paid_at)"
                    + " values (gen_random_uuid(), ?::uuid, 'barter', 1, now())", PART1));
        }
    }
}
