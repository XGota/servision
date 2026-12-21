package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.SQLException;
import java.util.UUID;

/**
 * A JSON request object whose fields are checked one by one. A bad field throws {@link Invalid}, which
 * {@link #guard} turns into {@code 422 {"error":"invalid_<field>"}}; an absent field reads as null, so updates
 * can leave it unchanged (use {@link #has} to tell absent from an explicit null).
 */
final class Body {
    static final class Invalid extends RuntimeException {
        Invalid(String field) {
            super("invalid_" + field, null, false, false);
        }
    }

    @FunctionalInterface
    interface Work {
        Reply run() throws SQLException;
    }

    private final JsonNode node;

    Body(JsonNode node) {
        this.node = node;
    }

    /** Runs {@code work}; an {@link Invalid} field becomes a 422. */
    static Reply guard(Work work) throws SQLException {
        try {
            return work.run();
        } catch (Invalid e) {
            return Reply.invalid(e.getMessage());
        }
    }

    boolean has(String field) {
        return node.has(field);
    }

    boolean isNull(String field) {
        return node.has(field) && node.get(field).isNull();
    }

    JsonNode raw(String field) {
        return node.get(field);
    }

    /** Required, textual, 1 to {@code max} characters after trimming. */
    String requiredText(String field, int max) {
        String v = optionalText(field, max);
        if (v == null || v.isEmpty()) throw new Invalid(field);
        return v;
    }

    /** Null when absent or null; otherwise trimmed text of at most {@code max} characters (may be empty). */
    String optionalText(String field, int max) {
        JsonNode v = node.get(field);
        if (v == null || v.isNull()) return null;
        if (!v.isTextual()) throw new Invalid(field);
        String t = v.asText().trim();
        if (t.length() > max) throw new Invalid(field);
        return t;
    }

    /** Null when absent or null; otherwise an integer within [min, max]. */
    Long integer(String field, long min, long max) {
        JsonNode v = node.get(field);
        if (v == null || v.isNull()) return null;
        if (!v.isIntegralNumber() || !v.canConvertToLong() || v.asLong() < min || v.asLong() > max) {
            throw new Invalid(field);
        }
        return v.asLong();
    }

    Long requiredInteger(String field, long min, long max) {
        Long v = integer(field, min, max);
        if (v == null) throw new Invalid(field);
        return v;
    }

    Boolean bool(String field) {
        JsonNode v = node.get(field);
        if (v == null || v.isNull()) return null;
        if (!v.isBoolean()) throw new Invalid(field);
        return v.asBoolean();
    }

    UUID uuid(String field) {
        JsonNode v = node.get(field);
        if (v == null || v.isNull()) return null;
        try {
            if (!v.isTextual()) throw new Invalid(field);
            return UUID.fromString(v.asText());
        } catch (IllegalArgumentException e) {
            throw new Invalid(field);
        }
    }
}
