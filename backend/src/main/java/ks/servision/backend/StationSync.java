package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import javax.sql.DataSource;

/**
 * Station to cloud sync. A station posts ordered batches of events ({@code bill.*}, {@code payment.*},
 * {@code fiscal.*}, {@code shift.*}, {@code cash.moved}); each batch is applied in order in one transaction.
 *
 * <p>Every event has an {@code id} (applied once per station: a repeat is skipped and reported so) and a
 * {@code seq}, the station's own counter starting at 1. A new event must carry exactly the next sequence number:
 * a gap, or a sequence number already used by another event, rejects the whole batch with
 * {@code 409} naming {@code expectedSeq}, and nothing of that batch is kept. The station row is locked for the
 * transaction, so two batches of one station never interleave.
 *
 * <p>The station's event log is append-only, so an event the cloud cannot apply (a reference that does not exist, a
 * bad field, a database rule) never blocks the log: it runs under a savepoint, is rolled back on its own, is recorded
 * as {@code refused} with a code and field, and the sequence moves on. Only an unreadable envelope, a gap and an
 * event id reused for another event reject the whole request.
 *
 * <p>The cloud copies what the station decided. It checks shapes and that every reference stays inside the venue, but
 * not the business rules (a bill may get lines after it was paid, say): the station is the writer.
 */
public final class StationSync {
    static final int MAX_BATCH = 200;
    private static final int MAX_COUPON_CHARS = 200_000;
    private static final int MAX_TEXT = 500;

    private static final Set<String> BILL_KINDS = Set.of("table", "counter", "takeaway");
    private static final Set<String> SPLITS = Set.of("whole", "by_item", "equal", "per_guest");
    private static final Set<String> METHODS = Set.of("cash", "card", "other");
    private static final Set<String> RECEIPT_TYPES = Set.of("sale", "cancel", "return");
    private static final Set<String> VAT = Set.of("A", "C", "D", "E");
    /** Accepted and kept in the event log; nothing in the cloud is derived from them yet. */
    private static final Set<String> LOG_ONLY = Set.of("fiscal.offline_started", "fiscal.offline_ended", "cash.moved");

    private final DataSource ds;
    private final Clock clock;

    public StationSync(DataSource ds, Clock clock) {
        this.ds = ds;
        this.clock = clock;
    }

    // ---- answers ----

    /** {@code code} and {@code field} say why an event is {@code refused}; {@code repeated} marks a resend of a refused event. */
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public record EventResult(UUID id, long seq, String status, String code, String field, Boolean repeated) {}

    public record Applied(int applied, int skipped, int refused, long lastSeq, List<EventResult> results) {}

    /** 409: the batch does not continue the station's sequence. */
    public record SequenceError(String error, long expectedSeq, long receivedSeq, int index, UUID eventId) {}

    /** 422: one event of the batch is not acceptable; {@code field} names the bad field when there is one, {@code reason} a refusal. */
    public record EventError(String error, int index, UUID eventId, String type, String field, String reason) {}

    /** 409: this event id was applied before, but as another event (different sequence number, type or content). */
    public record EventIdConflict(String error, int index, UUID eventId, long appliedSeq, long receivedSeq) {}

    /** A handler refuses the event for a reason that is more than a bad field. */
    private static final class Refused extends RuntimeException {
        final String field;
        final String reason;

        Refused(String field, String reason) {
            super(null, null, false, false);
            this.field = field;
            this.reason = reason;
        }
    }

    /** Thrown inside the transaction to roll the batch back with this answer. */
    private static final class Rejected extends RuntimeException {
        final Reply reply;

        Rejected(Reply reply) {
            super(null, null, false, false);
            this.reply = reply;
        }
    }

    private record Ctx(java.sql.Connection c, UUID venue, UUID station, Instant at) {}

    // ---- the batch ----

    public Reply apply(UUID venue, UUID station, Body body) throws SQLException {
        JsonNode events = body.raw("events");
        if (events == null || !events.isArray()) return Reply.error(400, "invalid_body");
        if (events.isEmpty() || events.size() > MAX_BATCH) return Reply.invalid("invalid_events");
        try {
            return Sql.tx(ds, c -> run(c, venue, station, events));
        } catch (Rejected r) {
            return r.reply;
        }
    }

    private Reply run(java.sql.Connection c, UUID venue, UUID station, JsonNode events) throws SQLException {
        Long last = Sql.first(c, "select last_event_seq from station where id = ? and venue_id = ?"
                + " and revoked_at is null for update", rs -> rs.getLong(1), station, venue);
        if (last == null) return Reply.error(403, "forbidden");
        long expected = last + 1;
        int applied = 0;
        int skipped = 0;
        int refused = 0;
        List<EventResult> results = new ArrayList<>();
        for (int i = 0; i < events.size(); i++) {
            JsonNode node = events.get(i);
            if (!node.isObject()) throw rejected(i, null, null, "event", null);
            Body ev = new Body(node);
            boolean nul = containsNul(node);
            UUID id = null;
            String type = null;
            long seq;
            Instant at;
            JsonNode data;
            // an envelope that cannot be read cannot be recorded either: the whole request is refused
            try {
                id = ev.uuid("id");
                if (id == null) throw new Body.Invalid("id");
                seq = ev.requiredInteger("seq", 1, Long.MAX_VALUE);
                // a type of NULs only is trimmed to nothing by requiredText: it is NUL content (refused), not an unreadable envelope
                String rawType = node.path("type").isTextual() ? node.get("type").textValue() : "";
                type = nul && rawType.indexOf('\0') >= 0 && rawType.length() <= 60 && rawType.trim().isEmpty()
                        ? rawType : ev.requiredText("type", 60);
                at = nul ? null : envelopeInstant(ev, "occurredAt");
                data = node.get("data");
                if (data == null || !data.isObject()) throw new Body.Invalid("data");
            } catch (Body.Invalid e) {
                throw rejected(i, id, type, e.getMessage().substring("invalid_".length()), null);
            }
            // text the database cannot hold (NUL) is kept in the log only as a sanitised copy; the event is refused
            String logType = nul ? sanitise(type) : type;
            JsonNode logData = nul ? sanitise(data) : data;
            String badTimestamp = nul ? null : timestampProblem(at);
            if (nul || badTimestamp != null) {
                Instant received = clock.instant();
                if (at == null || badTimestamp != null) at = received;
            }
            byte[] hash = hash(node.path("occurredAt").asText(), data);
            StoredEvent stored = Sql.first(c, "select seq, type, payload_hash, status, refusal_code, refusal_field from station_event"
                    + " where station_id = ? and id = ?", rs -> new StoredEvent(rs.getLong(1), rs.getString(2), rs.getBytes(3),
                            rs.getString(4), rs.getString(5), rs.getString(6)), station, id);
            if (stored != null) {
                // an identical resend is answered as before; the same id as another event is a station bug, not a retry
                if (stored.seq != seq || !stored.type.equals(logType) || !java.util.Arrays.equals(stored.hash, hash)) {
                    throw new Rejected(new Reply(409, new EventIdConflict("event_id_conflict", i, id, stored.seq, seq)));
                }
                if (stored.status.equals("refused")) {
                    refused++;
                    results.add(new EventResult(id, seq, "refused", stored.code, stored.field, true));
                } else {
                    skipped++;
                    results.add(new EventResult(id, seq, "skipped", null, null, null));
                }
                continue;
            }
            if (seq != expected) {
                String error = seq > expected ? "sequence_gap" : "sequence_conflict";
                throw new Rejected(new Reply(409, new SequenceError(error, expected, seq, i, id)));
            }
            // The station's log is append-only: an event the cloud cannot apply is rolled back on its own, recorded as
            // refused and passed over, so one bad event never blocks the events behind it.
            java.sql.Savepoint savepoint = c.setSavepoint();
            String code = null;
            String field = null;
            try {
                if (nul) throw new Refused(containsNul(data) ? "data" : "envelope", "invalid_text");
                if (badTimestamp != null) throw new Refused("occurredAt", "invalid_timestamp");
                handle(new Ctx(c, venue, station, at), type, new Body(data));
                c.releaseSavepoint(savepoint);
            } catch (Body.Invalid e) {
                c.rollback(savepoint);
                code = "invalid_field";
                field = e.getMessage().substring("invalid_".length());
            } catch (Refused e) {
                c.rollback(savepoint);
                code = e.reason;
                field = e.field;
            } catch (SQLException e) {
                // a constraint (23xxx) or a data exception (22xxx: a NUL in text, a number out of range, ...) is the
                // event's fault; anything else is a real failure
                String state = e.getSQLState();
                if (state == null || !(state.startsWith("23") || state.startsWith("22"))) throw e;
                c.rollback(savepoint);
                code = switch (state) {
                    case "23505" -> "already_exists";
                    case "23503" -> "unknown_reference";
                    case "22021", "22P05" -> "invalid_text";
                    default -> state.startsWith("22") ? "invalid_value" : "constraint_violation";
                };
            }
            Sql.exec(c, "insert into station_event (station_id, id, seq, type, occurred_at, received_at, payload, payload_hash,"
                    + " status, refusal_code, refusal_field) values (?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?)", station, id, seq,
                    logType, at, clock.instant(), logData.toString(), hash, code == null ? "applied" : "refused", code, field);
            expected++;
            if (code == null) {
                applied++;
                results.add(new EventResult(id, seq, "applied", null, null, null));
            } else {
                refused++;
                results.add(new EventResult(id, seq, "refused", code, field, null));
            }
        }
        long lastSeq = expected - 1;
        if (lastSeq > last) {
            Sql.exec(c, "update station set last_event_seq = ? where id = ?", lastSeq, station);
            Auth.audit(c, clock.instant(), null, "station.sync", venue, Map.of("stationId", station, "applied", applied,
                    "skipped", skipped, "refused", refused, "lastSeq", lastSeq));
        }
        return Reply.ok(new Applied(applied, skipped, refused, lastSeq, results));
    }

    private static Rejected rejected(int index, UUID id, String type, String field, String reason) {
        return new Rejected(new Reply(422, new EventError("invalid_event", index, id, type, field, reason)));
    }

    private record StoredEvent(long seq, String type, byte[] hash, String status, String code, String field) {}

    /** SHA-256 of {@code occurredAt} and the data as JSON with sorted keys, so a re-serialised resend still matches. */
    private static byte[] hash(String occurredAt, JsonNode data) {
        try {
            Object canonical = Json.MAPPER.treeToValue(data, Object.class);
            String text = occurredAt + "\n" + Json.MAPPER.writer()
                    .with(com.fasterxml.jackson.databind.SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
                    .writeValueAsString(canonical);
            return java.security.MessageDigest.getInstance("SHA-256").digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        } catch (com.fasterxml.jackson.core.JsonProcessingException | java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static final Instant EARLIEST = Instant.parse("2000-01-01T00:00:00Z");

    /** Station clocks are wrong now and then, but not by decades; up to a day ahead covers a clock that runs fast. */
    private String timestampProblem(Instant at) {
        return at.isBefore(EARLIEST) || at.isAfter(clock.instant().plus(java.time.Duration.ofDays(1))) ? "invalid_timestamp" : null;
    }

    private static final java.util.regex.Pattern BIG_YEAR = java.util.regex.Pattern.compile("^[+-]?\\d{5,}-.*");

    /** The envelope's time: an out of range one is parsed here and refused by the caller; garbage is unreadable. */
    private static Instant envelopeInstant(Body ev, String field) {
        String text = ev.optionalText(field, 40);
        if (text == null) throw new Body.Invalid(field);
        try {
            return Instant.parse(text);
        } catch (DateTimeParseException e) {
            // a year of five digits or more is a time, just not a sane one
            if (BIG_YEAR.matcher(text).matches()) return Instant.MAX;
            throw new Body.Invalid(field);
        }
    }

    private Instant instant(Body ev, String field) {
        Instant at = envelopeInstant(ev, field);
        if (timestampProblem(at) != null) throw new Body.Invalid(field);
        return at;
    }

    /** Iterative, each node visited once: deep nesting costs neither time out of proportion nor stack. */
    private static boolean containsNul(JsonNode root) {
        java.util.ArrayDeque<JsonNode> todo = new java.util.ArrayDeque<>();
        todo.push(root);
        while (!todo.isEmpty()) {
            JsonNode n = todo.pop();
            if (n.isTextual()) {
                if (n.textValue().indexOf('\0') >= 0) return true;
            } else if (n.isObject()) {
                for (java.util.Iterator<Map.Entry<String, JsonNode>> it = n.fields(); it.hasNext();) {
                    Map.Entry<String, JsonNode> e = it.next();
                    if (e.getKey().indexOf('\0') >= 0) return true;
                    todo.push(e.getValue());
                }
            } else if (n.isArray()) {
                for (JsonNode child : n) todo.push(child);
            }
        }
        return false;
    }

    private static String sanitise(String s) {
        return s.replace('\0', '\uFFFD');
    }

    private static JsonNode sanitise(JsonNode n) {
        if (n.isTextual()) return com.fasterxml.jackson.databind.node.TextNode.valueOf(sanitise(n.textValue()));
        if (n.isObject()) {
            com.fasterxml.jackson.databind.node.ObjectNode o = Json.MAPPER.createObjectNode();
            n.fields().forEachRemaining(e -> o.set(sanitise(e.getKey()), sanitise(e.getValue())));
            return o;
        }
        if (n.isArray()) {
            com.fasterxml.jackson.databind.node.ArrayNode a = Json.MAPPER.createArrayNode();
            n.forEach(child -> a.add(sanitise(child)));
            return a;
        }
        return n;
    }

    private Instant optionalInstant(Body d, String field, Instant fallback) {
        return d.has(field) && !d.isNull(field) ? instant(d, field) : fallback;
    }

    // ---- the events ----

    private void handle(Ctx x, String type, Body d) throws SQLException {
        switch (type) {
            case "bill.opened" -> billOpened(x, d);
            case "bill.line_added" -> lineAdded(x, d);
            case "bill.line_sent" -> lineStatus(x, d, "sent", true);
            case "bill.line_voided" -> lineStatus(x, d, "voided", false);
            case "bill.line_comped" -> lineStatus(x, d, "comped", false);
            case "bill.split" -> billSplit(x, d);
            case "payment.taken" -> paymentTaken(x, d);
            case "fiscal.receipt_signed" -> receiptSigned(x, d);
            case "fiscal.receipt_sent" -> receiptSent(x, d);
            case "fiscal.receipt_rejected" -> receiptRejected(x, d);
            case "shift.opened" -> shiftOpened(x, d);
            case "shift.closed" -> shiftClosed(x, d);
            default -> {
                // a newer station may send types this cloud does not know: refused, and the log moves on
                if (!LOG_ONLY.contains(type)) throw new Refused("type", "unknown_event_type");
            }
        }
    }

    private static UUID required(Body d, String field) {
        UUID v = d.uuid(field);
        if (v == null) throw new Body.Invalid(field);
        return v;
    }

    private static String oneOf(Body d, String field, Set<String> allowed) {
        String v = d.requiredText(field, 20);
        if (!allowed.contains(v)) throw new Body.Invalid(field);
        return v;
    }

    private static long money(Body d, String field) {
        return d.requiredInteger(field, 0, 100_000_000_000L);
    }

    private static Long optionalMoney(Body d, String field) {
        return d.integer(field, 0, 100_000_000_000L);
    }

    private void billOpened(Ctx x, Body d) throws SQLException {
        UUID bill = required(d, "billId");
        UUID tab = d.uuid("tabId");
        UUID table = d.uuid("tableId");
        String kind = oneOf(d, "kind", BILL_KINDS);
        if (tab != null && !Sql.exists(x.c, "select 1 from tab where id = ? and venue_id = ?", tab, x.venue)) {
            throw new Body.Invalid("tabId");
        }
        if (table != null && !Sql.exists(x.c, "select 1 from dining_table where id = ? and venue_id = ?", table, x.venue)) {
            throw new Body.Invalid("tableId");
        }
        Sql.exec(x.c, "insert into bill (id, venue_id, station_id, tab_id, table_id, kind, opened_at)"
                + " values (?, ?, ?, ?, ?, ?, ?)", bill, x.venue, x.station, tab, table, kind, x.at);
    }

    private void requireBill(Ctx x, UUID bill, String field) throws SQLException {
        if (!Sql.exists(x.c, "select 1 from bill where id = ? and venue_id = ?", bill, x.venue)) throw new Body.Invalid(field);
    }

    private void lineAdded(Ctx x, Body d) throws SQLException {
        UUID line = required(d, "lineId");
        UUID bill = required(d, "billId");
        requireBill(x, bill, "billId");
        UUID orderLine = d.uuid("orderLineId");
        if (orderLine != null && !Sql.exists(x.c, "select 1 from order_line ol join guest_order o on o.id = ol.order_id"
                + " join tab t on t.id = o.tab_id where ol.id = ? and t.venue_id = ?", orderLine, x.venue)) {
            throw new Body.Invalid("orderLineId");
        }
        JsonNode names = d.raw("nameI18n");
        if (names == null || !names.isObject() || names.isEmpty() || names.size() > 8) throw new Body.Invalid("nameI18n");
        names.fields().forEachRemaining(e -> {
            if (!e.getValue().isTextual() || e.getValue().asText().isBlank() || e.getValue().asText().length() > 120) {
                throw new Body.Invalid("nameI18n");
            }
        });
        long qty = d.requiredInteger("qtyMilli", 1, 1_000_000_000L);
        long price = d.requiredInteger("unitPriceE4", 0, 100_000_000_000L);
        String vat = oneOf(d, "vatLetter", VAT);
        Sql.exec(x.c, "insert into bill_line (id, bill_id, order_line_id, name_i18n, qty_milli, unit_price_e4, vat_letter)"
                + " values (?, ?, ?, ?::jsonb, ?, ?, ?)", line, bill, orderLine, names.toString(), qty, price, vat);
    }

    private void lineStatus(Ctx x, Body d, String status, boolean sent) throws SQLException {
        UUID line = required(d, "lineId");
        String reason = d.optionalText("reason", MAX_TEXT);
        Instant sentAt = sent ? optionalInstant(d, "sentAt", x.at) : null;
        int n = Sql.exec(x.c, "update bill_line l set status = ?, reason = coalesce(?, l.reason),"
                + " sent_at = coalesce(?, l.sent_at) from bill b where l.id = ? and b.id = l.bill_id and b.venue_id = ?",
                status, reason, sentAt, line, x.venue);
        if (n == 0) throw new Body.Invalid("lineId");
    }

    /**
     * A split replaces the bill's split: parts missing from the event are deleted, unless one has a payment or a
     * receipt (then the split is final and the event is refused). Part numbers may move between parts within the
     * event (the unique constraint is checked at the end of it).
     */
    private void billSplit(Ctx x, Body d) throws SQLException {
        UUID bill = required(d, "billId");
        requireBill(x, bill, "billId");
        JsonNode parts = d.raw("parts");
        if (parts == null || !parts.isArray() || parts.isEmpty() || parts.size() > 50) throw new Body.Invalid("parts");
        List<Body> bodies = new ArrayList<>();
        java.util.Set<UUID> keep = new java.util.HashSet<>();
        for (JsonNode node : parts) {
            if (!node.isObject()) throw new Body.Invalid("parts");
            Body p = new Body(node);
            if (!keep.add(required(p, "partId"))) throw new Body.Invalid("parts");
            bodies.add(p);
        }
        List<UUID> dropped = Sql.query(x.c, "select id from bill_part where bill_id = ? and not (id = any(?))",
                rs -> rs.getObject(1, UUID.class), bill, x.c.createArrayOf("uuid", keep.toArray()));
        for (UUID part : dropped) {
            if (Sql.exists(x.c, "select 1 from payment where bill_part_id = ?", part)) throw new Refused("parts", "part_has_payment");
            if (Sql.exists(x.c, "select 1 from fiscal_receipt where bill_part_id = ?", part)) throw new Refused("parts", "part_has_receipt");
        }
        Sql.exec(x.c, "set constraints bill_part_no_unique deferred");
        Sql.exec(x.c, "delete from bill_part where bill_id = ? and not (id = any(?))", bill, x.c.createArrayOf("uuid", keep.toArray()));
        for (Body p : bodies) {
            UUID id = required(p, "partId");
            long no = p.requiredInteger("partNo", 1, 50);
            String split = oneOf(p, "split", SPLITS);
            Long discountOrNull = optionalMoney(p, "discountMinor");
            long discount = discountOrNull == null ? 0 : discountOrNull;
            long total = money(p, "totalMinor");
            // a part is rewritten only by its own bill
            int n = Sql.exec(x.c, "insert into bill_part (id, bill_id, part_no, split, discount_minor, total_minor)"
                    + " values (?, ?, ?, ?, ?, ?) on conflict (id) do update set part_no = excluded.part_no,"
                    + " split = excluded.split, discount_minor = excluded.discount_minor, total_minor = excluded.total_minor"
                    + " where bill_part.bill_id = excluded.bill_id", id, bill, (int) no, split, discount, total);
            if (n == 0) throw new Body.Invalid("parts");
        }
        // a duplicate part number surfaces here (23505, so a 422) and not at commit
        Sql.exec(x.c, "set constraints bill_part_no_unique immediate");
        refreshStatus(x, bill);
    }

    /** Paid when every part is paid in full (and there is a part); back to paying when a re-split or a new total says otherwise. */
    private void refreshStatus(Ctx x, UUID bill) throws SQLException {
        boolean unpaid = Sql.exists(x.c, "select 1 from bill_part p where p.bill_id = ? and p.total_minor >"
                + " (select coalesce(sum(amount_minor), 0) from payment where bill_part_id = p.id)", bill);
        if (unpaid) {
            Sql.exec(x.c, "update bill set status = 'paying', closed_at = null where id = ? and status in ('open', 'paying', 'paid')", bill);
        } else {
            Sql.exec(x.c, "update bill set status = 'paid', closed_at = coalesce(closed_at, ?)"
                    + " where id = ? and status in ('open', 'paying')", x.at, bill);
        }
    }

    private void paymentTaken(Ctx x, Body d) throws SQLException {
        UUID id = required(d, "paymentId");
        UUID part = required(d, "billPartId");
        UUID bill = Sql.first(x.c, "select p.bill_id from bill_part p join bill b on b.id = p.bill_id"
                + " where p.id = ? and b.venue_id = ?", rs -> rs.getObject(1, UUID.class), part, x.venue);
        if (bill == null) throw new Body.Invalid("billPartId");
        String method = oneOf(d, "method", METHODS);
        long amount = money(d, "amountMinor");
        Long tendered = optionalMoney(d, "tenderedMinor");
        Long change = optionalMoney(d, "changeMinor");
        Long tip = optionalMoney(d, "tipMinor");
        String terminal = d.optionalText("terminalRef", 100);
        UUID operator = d.uuid("operatorId");
        Sql.exec(x.c, "insert into payment (id, bill_part_id, method, amount_minor, tendered_minor, change_minor, tip_minor,"
                + " terminal_ref, operator_id, paid_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, part, method, amount, tendered, change, tip == null ? 0L : tip, terminal, operator, x.at);
        refreshStatus(x, bill);
    }

    private void receiptSigned(Ctx x, Body d) throws SQLException {
        UUID id = required(d, "receiptId");
        UUID part = d.uuid("billPartId");
        UUID bill = d.uuid("billId");
        if (bill != null) requireBill(x, bill, "billId");
        if (part != null) {
            UUID partBill = Sql.first(x.c, "select p.bill_id from bill_part p join bill b on b.id = p.bill_id"
                    + " where p.id = ? and b.venue_id = ?", rs -> rs.getObject(1, UUID.class), part, x.venue);
            if (partBill == null) throw new Body.Invalid("billPartId");
            if (bill != null && !bill.equals(partBill)) throw new Body.Invalid("billId");
            bill = partBill;
        }
        String type = oneOf(d, "type", RECEIPT_TYPES);
        UUID reference = d.uuid("referenceReceiptId");
        if (type.equals("sale") != (reference == null)) throw new Body.Invalid("referenceReceiptId");
        if (reference != null && !Sql.exists(x.c, "select 1 from fiscal_receipt where id = ? and venue_id = ?",
                reference, x.venue)) {
            throw new Body.Invalid("referenceReceiptId");
        }
        String coupon = d.optionalText("couponId", 100);
        String receiptNo = d.requiredText("receiptNo", 64);
        Long daily = d.integer("dailyNo", 0, 10_000_000);
        long total = d.requiredInteger("totalMinor", -100_000_000_000L, 100_000_000_000L);
        JsonNode tax = d.raw("taxGroups");
        if (tax != null && !tax.isNull() && !tax.isContainerNode()) throw new Body.Invalid("taxGroups");
        String payload = d.requiredText("payloadB64", MAX_COUPON_CHARS);
        try {
            Base64.getMimeDecoder().decode(payload);
        } catch (IllegalArgumentException e) {
            throw new Body.Invalid("payloadB64");
        }
        String signature = d.requiredText("signature", MAX_COUPON_CHARS);
        String qr = d.optionalText("qrPayload", MAX_COUPON_CHARS);
        boolean offline = Boolean.TRUE.equals(d.bool("issuedOffline"));
        Instant signedAt = optionalInstant(d, "signedAt", x.at);
        Sql.exec(x.c, "insert into fiscal_receipt (id, venue_id, station_id, bill_id, bill_part_id, type, reference_receipt_id,"
                + " coupon_id, receipt_no, daily_no, total_minor, tax_groups, payload_b64, signature, qr_payload,"
                + " issued_offline, issued_at, status) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, 'queued')",
                id, x.venue, x.station, bill, part, type, reference, coupon, receiptNo, daily == null ? null : daily.intValue(),
                total, tax == null || tax.isNull() ? null : tax.toString(), payload, signature, qr, offline, signedAt);
    }

    private void receiptSent(Ctx x, Body d) throws SQLException {
        UUID id = required(d, "receiptId");
        String transaction = d.optionalText("transactionNo", 100);
        Instant sentAt = optionalInstant(d, "sentAt", x.at);
        int n = Sql.exec(x.c, "update fiscal_receipt set status = 'sent', sent_at = ?, failure_reason = null,"
                + " transaction_no = coalesce(?, transaction_no) where id = ? and venue_id = ?", sentAt, transaction, id, x.venue);
        if (n == 0) throw new Body.Invalid("receiptId");
    }

    private void receiptRejected(Ctx x, Body d) throws SQLException {
        UUID id = required(d, "receiptId");
        String reason = d.optionalText("reason", MAX_TEXT);
        int n = Sql.exec(x.c, "update fiscal_receipt set status = 'rejected', failure_reason = ? where id = ? and venue_id = ?",
                reason, id, x.venue);
        if (n == 0) throw new Body.Invalid("receiptId");
    }

    private void shiftOpened(Ctx x, Body d) throws SQLException {
        UUID id = required(d, "shiftId");
        UUID by = d.uuid("openedBy");
        Long float_ = optionalMoney(d, "floatMinor");
        Sql.exec(x.c, "insert into shift (id, venue_id, station_id, opened_by, float_minor, opened_at)"
                + " values (?, ?, ?, ?, ?, ?)", id, x.venue, x.station, by, float_ == null ? 0L : float_, x.at);
    }

    private void shiftClosed(Ctx x, Body d) throws SQLException {
        UUID id = required(d, "shiftId");
        long expected = d.requiredInteger("expectedCashMinor", -100_000_000_000L, 100_000_000_000L);
        long counted = d.requiredInteger("countedCashMinor", 0, 100_000_000_000L);
        int n = Sql.exec(x.c, "update shift set expected_cash_minor = ?, counted_cash_minor = ?, variance_minor = ?,"
                + " closed_at = ? where id = ? and venue_id = ? and station_id = ? and closed_at is null",
                expected, counted, counted - expected, x.at, id, x.venue, x.station);
        if (n == 0) throw new Body.Invalid("shiftId");
    }

    // ---- down: what a station reads besides the tables and the menu ----

    public record VenueConfig(
            UUID id, String name, String timezone, String currency, List<String> languages, int tableAlertMinutes) {}

    public VenueConfig config(UUID venue) throws SQLException {
        try (java.sql.Connection c = ds.getConnection()) {
            return Sql.first(c, "select id, name, timezone, currency, languages, table_alert_minutes from venue where id = ?",
                    rs -> new VenueConfig(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getString(4),
                            List.of((String[]) rs.getArray(5).getArray()), rs.getInt(6)), venue);
        }
    }
}
