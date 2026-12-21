package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;

/** Read side of the bills a station has synced (see {@link StationSync}): bills with their lines, parts, payments and receipts. */
public final class Bills {
    static final int DEFAULT_LIMIT = 50;
    static final int MAX_LIMIT = 200;

    private final DataSource ds;

    public Bills(DataSource ds) {
        this.ds = ds;
    }

    public record Line(
            UUID id, UUID orderLineId, JsonNode nameI18n, long qtyMilli, long unitPriceE4, String vatLetter, String status,
            Instant sentAt, String reason) {}

    public record Payment(
            UUID id, String method, long amountMinor, Long tenderedMinor, Long changeMinor, long tipMinor,
            String terminalRef, UUID operatorId, Instant paidAt) {}

    public record Part(
            UUID id, int partNo, String split, long discountMinor, long totalMinor, List<Payment> payments) {}

    /** The cloud's copy of a receipt as the station issued it: {@code payloadB64} is the signed coupon. */
    public record Receipt(
            UUID id, UUID billPartId, String type, UUID referenceReceiptId, String couponId, String receiptNo,
            Integer dailyNo, long totalMinor, JsonNode taxGroups, String payloadB64, String signature, String qrPayload,
            String transactionNo, boolean issuedOffline, Instant issuedAt, Instant sentAt, String status,
            String failureReason, UUID stationId) {}

    public record Bill(
            UUID id, UUID stationId, UUID tabId, UUID tableId, String kind, String status, Instant openedAt,
            Instant closedAt, List<Line> lines, List<Part> parts, List<Receipt> receipts) {}

    /** Newest first. {@code status} filters when not null; {@code limit} is capped at {@link #MAX_LIMIT}. */
    public List<Bill> list(UUID venue, String status, int limit) throws SQLException {
        int n = Math.max(1, Math.min(limit, MAX_LIMIT));
        try (Connection c = ds.getConnection()) {
            List<UUID> ids = new ArrayList<>();
            Map<UUID, Object[]> heads = new LinkedHashMap<>();
            Sql.query(c, "select id, station_id, tab_id, table_id, kind, status, opened_at, closed_at from bill"
                    + " where venue_id = ? and (?::text is null or status = ?) order by opened_at desc, id limit ?", rs -> {
                        UUID id = rs.getObject(1, UUID.class);
                        ids.add(id);
                        heads.put(id, new Object[] {rs.getObject(2, UUID.class), rs.getObject(3, UUID.class),
                            rs.getObject(4, UUID.class), rs.getString(5), rs.getString(6), Sql.instant(rs, "opened_at"),
                            Sql.instant(rs, "closed_at")});
                        return id;
                    }, venue, status, status, n);
            java.sql.Array array = c.createArrayOf("uuid", ids.toArray());
            Map<UUID, List<Line>> lines = new LinkedHashMap<>();
            Sql.query(c, "select bill_id, id, order_line_id, name_i18n, qty_milli, unit_price_e4, vat_letter, status, sent_at,"
                    + " reason from bill_line where bill_id = any(?) order by bill_id, ctid", rs -> {
                        lines.computeIfAbsent(rs.getObject(1, UUID.class), k -> new ArrayList<>()).add(new Line(
                                rs.getObject(2, UUID.class), rs.getObject(3, UUID.class), json(rs.getString(4)),
                                rs.getLong(5), rs.getLong(6), rs.getString(7), rs.getString(8), Sql.instant(rs, "sent_at"),
                                rs.getString(10)));
                        return null;
                    }, array);
            Map<UUID, List<Payment>> payments = new LinkedHashMap<>();
            Sql.query(c, "select p.bill_part_id, p.id, p.method, p.amount_minor, p.tendered_minor, p.change_minor, p.tip_minor,"
                    + " p.terminal_ref, p.operator_id, p.paid_at from payment p join bill_part bp on bp.id = p.bill_part_id"
                    + " where bp.bill_id = any(?) order by p.paid_at, p.id", rs -> {
                        payments.computeIfAbsent(rs.getObject(1, UUID.class), k -> new ArrayList<>()).add(new Payment(
                                rs.getObject(2, UUID.class), rs.getString(3), rs.getLong(4), (Long) rs.getObject(5),
                                (Long) rs.getObject(6), rs.getLong(7), rs.getString(8), rs.getObject(9, UUID.class),
                                Sql.instant(rs, "paid_at")));
                        return null;
                    }, array);
            Map<UUID, List<Part>> parts = new LinkedHashMap<>();
            Sql.query(c, "select bill_id, id, part_no, split, discount_minor, total_minor from bill_part"
                    + " where bill_id = any(?) order by bill_id, part_no", rs -> {
                        UUID part = rs.getObject(2, UUID.class);
                        parts.computeIfAbsent(rs.getObject(1, UUID.class), k -> new ArrayList<>()).add(new Part(part,
                                rs.getInt(3), rs.getString(4), rs.getLong(5), rs.getLong(6),
                                payments.getOrDefault(part, List.of())));
                        return null;
                    }, array);
            Map<UUID, List<Receipt>> receipts = new LinkedHashMap<>();
            Sql.query(c, "select r.bill_id, r.id, r.bill_part_id, r.type, r.reference_receipt_id, r.coupon_id, r.receipt_no,"
                    + " r.daily_no, r.total_minor, r.tax_groups, r.payload_b64, r.signature, r.qr_payload, r.transaction_no,"
                    + " r.issued_offline, r.issued_at, r.sent_at, r.status, r.failure_reason, r.station_id"
                    + " from fiscal_receipt r where r.bill_id = any(?)"
                    + " order by r.issued_at, r.id", rs -> {
                        receipts.computeIfAbsent(rs.getObject(1, UUID.class), k -> new ArrayList<>()).add(new Receipt(
                                rs.getObject(2, UUID.class), rs.getObject(3, UUID.class), rs.getString(4),
                                rs.getObject(5, UUID.class), rs.getString(6), rs.getString(7), (Integer) rs.getObject(8),
                                rs.getLong(9), json(rs.getString(10)), rs.getString(11), rs.getString(12), rs.getString(13),
                                rs.getString(14), rs.getBoolean(15), Sql.instant(rs, "issued_at"), Sql.instant(rs, "sent_at"),
                                rs.getString(18), rs.getString(19), rs.getObject(20, UUID.class)));
                        return null;
                    }, array);
            List<Bill> out = new ArrayList<>();
            for (UUID id : ids) {
                Object[] h = heads.get(id);
                out.add(new Bill(id, (UUID) h[0], (UUID) h[1], (UUID) h[2], (String) h[3], (String) h[4], (Instant) h[5],
                        (Instant) h[6], lines.getOrDefault(id, List.of()), parts.getOrDefault(id, List.of()),
                        receipts.getOrDefault(id, List.of())));
            }
            return out;
        }
    }

    private static JsonNode json(String text) throws SQLException {
        if (text == null) return null;
        try {
            return Json.MAPPER.readTree(text);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new SQLException("stored JSON is unreadable", e);
        }
    }
}
