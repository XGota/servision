package ks.servision.backend;

import java.math.BigDecimal;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import ks.servision.backend.AdminViews.ImportError;

/**
 * Menu CSV: parsing (RFC 4180: quoted fields, commas and line breaks inside quotes, CRLF, a UTF-8 BOM) and checking
 * of every row. Pure, no database: {@link PlatformAdmin#importMenu} decides what to write from the result.
 *
 * <p>The separator is {@code ,} or {@code ;}, taken from the header line (see {@link #delimiter}): Excel in many
 * European locales writes {@code ;}-separated files with decimal commas.
 *
 * <p>The header is required. Columns {@code category}, {@code name_sq}, {@code price} and {@code vat} must be
 * present, {@code name_en} and {@code available} may be; names are case-insensitive, their order is free, anything
 * else is refused (a mistyped optional column would otherwise be dropped silently). Errors carry the physical line
 * of the record (the header is line 1) and the column name, or null when the whole row is wrong.
 */
final class MenuCsv {
    static final int MAX_BYTES = 256 * 1024;
    static final int MAX_ERRORS = 100;
    private static final int MAX_NAME = 80;
    private static final List<String> REQUIRED = List.of("category", "name_sq", "price", "vat");
    private static final Set<String> KNOWN = Set.of("category", "name_sq", "name_en", "price", "vat", "available");
    private static final Pattern PRICE = Pattern.compile("(\\d+)(?:[.,](\\d+))?");
    private static final Set<String> TRUE = Set.of("true", "1", "po");
    private static final Set<String> FALSE = Set.of("false", "0", "jo");

    private MenuCsv() {}

    /** A checked row: names trimmed, {@code nameEn} null when empty. */
    record Item(int line, String category, String nameSq, String nameEn, long priceE4, String vat, boolean available) {}

    /** {@code rows} counts data rows (blank lines excluded); {@code items} is empty when there are errors. */
    record Parsed(int rows, List<Item> items, List<ImportError> errors, boolean errorsTruncated) {}

    /** UTF-8 text of the upload, without a BOM; null when the bytes are not valid UTF-8. */
    static String decode(byte[] bytes) {
        try {
            String text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
            return text.startsWith("﻿") ? text.substring(1) : text;
        } catch (CharacterCodingException e) {
            return null;
        }
    }

    static Parsed parse(String raw) {
        String text = raw.startsWith("\uFEFF") ? raw.substring(1) : raw;
        List<ImportError> errors = new ArrayList<>();
        boolean[] truncated = {false};
        List<Record> records = records(text, delimiter(text), errors, truncated);
        List<Item> items = new ArrayList<>();
        int rows = 0;
        Map<String, Integer> firstLine = new java.util.HashMap<>();
        if (records.isEmpty()) {
            if (errors.isEmpty()) add(errors, truncated, 1, null, "the file is empty: the first line must be the header");
            return new Parsed(0, items, errors, truncated[0]);
        }
        Map<String, Integer> columns = header(records.get(0), errors, truncated);
        for (int i = 1; i < records.size(); i++) {
            Record r = records.get(i);
            if (r.fields().stream().allMatch(String::isBlank)) continue; // blank line
            rows++;
            if (columns == null) continue; // no usable header: rows cannot be read, the header errors stand
            if (r.fields().size() != columns.size()) {
                String hint = r.fields().size() > columns.size()
                        ? ": a decimal comma such as 1,50 must be in quotes (\"1,50\"), or the file must use ';' as the separator"
                        : "";
                add(errors, truncated, r.line(), null,
                        "expected " + columns.size() + " columns but found " + r.fields().size() + hint);
                continue;
            }
            Item item = item(r, columns, errors, truncated);
            if (item == null) continue;
            Integer first = firstLine.putIfAbsent(key(item), item.line());
            if (first != null) {
                add(errors, truncated, r.line(), "name_sq", "duplicate of line " + first + " (same category and name_sq)");
                continue;
            }
            items.add(item);
        }
        return new Parsed(rows, errors.isEmpty() ? items : List.of(), errors, truncated[0]);
    }

    /** Category and Albanian name, ignoring case and surrounding spaces: what makes two items the same dish. */
    static String key(Item i) {
        return key(i.category(), i.nameSq());
    }

    static String key(String category, String nameSq) {
        return category.trim().toLowerCase(Locale.ROOT) + "\u0000" + nameSq.trim().toLowerCase(Locale.ROOT);
    }

    /**
     * {@code ;} when the header line has a {@code ;} outside quotes and no {@code ,} outside quotes, otherwise {@code ,}.
     * Only the header decides: data rows are split with the same character.
     */
    static char delimiter(String text) {
        boolean quoted = false;
        boolean comma = false;
        boolean semicolon = false;
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (ch == '"') {
                quoted = !quoted; // a doubled quote toggles twice
            } else if (!quoted) {
                if (ch == '\n' || ch == '\r') break;
                if (ch == ',') comma = true;
                if (ch == ';') semicolon = true;
            }
        }
        return semicolon && !comma ? ';' : ',';
    }

    private static Map<String, Integer> header(Record r, List<ImportError> errors, boolean[] truncated) {
        Map<String, Integer> columns = new LinkedHashMap<>();
        boolean ok = true;
        for (int i = 0; i < r.fields().size(); i++) {
            String name = r.fields().get(i).trim().toLowerCase(Locale.ROOT);
            if (!KNOWN.contains(name)) {
                add(errors, truncated, 1, name.isEmpty() ? null : name,
                        name.isEmpty() ? "empty column name" : "unknown column");
                ok = false;
            } else if (columns.put(name, i) != null) {
                add(errors, truncated, 1, name, "column appears twice");
                ok = false;
            }
        }
        for (String required : REQUIRED) {
            if (!columns.containsKey(required)) {
                add(errors, truncated, 1, required, "missing column");
                ok = false;
            }
        }
        return ok ? columns : null;
    }

    private static Item item(Record r, Map<String, Integer> columns, List<ImportError> errors, boolean[] truncated) {
        int before = errors.size();
        String category = text(r, columns, "category", MAX_NAME, true, errors, truncated);
        String nameSq = text(r, columns, "name_sq", MAX_NAME, true, errors, truncated);
        String nameEn = text(r, columns, "name_en", MAX_NAME, false, errors, truncated);
        Long price = price(r.fields().get(columns.get("price")), r.line(), errors, truncated);
        String vat = r.fields().get(columns.get("vat")).trim().toUpperCase(Locale.ROOT);
        if (!Set.of("A", "C", "D", "E").contains(vat)) {
            add(errors, truncated, r.line(), "vat", "VAT must be A, C, D or E");
        }
        boolean available = true;
        if (columns.containsKey("available")) {
            String raw = r.fields().get(columns.get("available")).trim().toLowerCase(Locale.ROOT);
            if (TRUE.contains(raw) || raw.isEmpty()) {
                available = true;
            } else if (FALSE.contains(raw)) {
                available = false;
            } else {
                add(errors, truncated, r.line(), "available", "available must be true, false, 1, 0, po or jo");
            }
        }
        if (errors.size() > before || truncated[0]) return null;
        return new Item(r.line(), category, nameSq, nameEn == null || nameEn.isEmpty() ? null : nameEn, price, vat, available);
    }

    private static String text(
            Record r, Map<String, Integer> columns, String column, int max, boolean required, List<ImportError> errors,
            boolean[] truncated) {
        Integer at = columns.get(column);
        String v = at == null ? "" : r.fields().get(at).trim();
        if (required && v.isEmpty()) {
            add(errors, truncated, r.line(), column, "required");
        } else if (v.length() > max) {
            add(errors, truncated, r.line(), column, "at most " + max + " characters");
        }
        return v;
    }

    /** "1,50", "1.50" or "1" to euro units times 10,000; null (with an error) when it is not a price. */
    private static Long price(String raw, int line, List<ImportError> errors, boolean[] truncated) {
        String v = raw.trim();
        if (v.isEmpty()) {
            add(errors, truncated, line, "price", "required");
            return null;
        }
        if (v.startsWith("-")) {
            add(errors, truncated, line, "price", "price cannot be negative");
            return null;
        }
        var m = PRICE.matcher(v);
        if (!m.matches()) {
            add(errors, truncated, line, "price", "not a price: use 1, 1.50 or 1,50");
            return null;
        }
        if (m.group(2) != null && m.group(2).length() > 4) {
            add(errors, truncated, line, "price", "at most 4 decimals");
            return null;
        }
        BigDecimal euros = new BigDecimal(m.group(1) + (m.group(2) == null ? "" : "." + m.group(2)));
        if (euros.compareTo(BigDecimal.valueOf(MenuAdmin.MAX_PRICE_E4, 4)) > 0) {
            add(errors, truncated, line, "price", "price is above 10000");
            return null;
        }
        return euros.movePointRight(4).longValueExact();
    }

    private static void add(List<ImportError> errors, boolean[] truncated, int line, String column, String message) {
        if (errors.size() >= MAX_ERRORS) {
            truncated[0] = true;
        } else {
            errors.add(new ImportError(line, column, message));
        }
    }

    // ---- RFC 4180 records ----

    private record Record(int line, List<String> fields) {}

    /**
     * Splits the text into records. {@code line} is where the record starts (physical, 1-based). A quote opens a
     * quoted field only at the start of a field; inside one, {@code ""} is a quote. An unterminated quote is an
     * error at the line it opened on and ends parsing.
     */
    private static List<Record> records(String text, char delimiter, List<ImportError> errors, boolean[] truncated) {
        List<Record> out = new ArrayList<>();
        List<String> fields = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        int line = 1;
        int recordLine = 1;
        int quoteLine = 0;
        boolean quoted = false;
        boolean wasQuoted = false;
        boolean any = false; // the record has seen a character
        int n = text.length();
        for (int i = 0; i < n; i++) {
            char ch = text.charAt(i);
            if (quoted) {
                if (ch == '"') {
                    if (i + 1 < n && text.charAt(i + 1) == '"') {
                        field.append('"');
                        i++;
                    } else {
                        quoted = false;
                    }
                } else {
                    if (ch == '\n') line++;
                    field.append(ch);
                }
                continue;
            }
            if (ch == delimiter) {
                fields.add(field.toString());
                field.setLength(0);
                wasQuoted = false;
                any = true;
                continue;
            }
            switch (ch) {
                case '"' -> {
                    if (field.length() == 0 && !wasQuoted) {
                        quoted = true;
                        wasQuoted = true;
                        quoteLine = line;
                    } else {
                        field.append(ch); // a stray quote inside an unquoted field is kept as text
                    }
                    any = true;
                }
                case '\r', '\n' -> {
                    if (ch == '\r' && i + 1 < n && text.charAt(i + 1) == '\n') i++;
                    if (any) {
                        fields.add(field.toString());
                        out.add(new Record(recordLine, fields));
                    }
                    fields = new ArrayList<>();
                    field.setLength(0);
                    wasQuoted = false;
                    any = false;
                    line++;
                    recordLine = line;
                }
                default -> {
                    field.append(ch);
                    any = true;
                }
            }
        }
        if (quoted) {
            add(errors, truncated, quoteLine, null, "a quoted field is never closed");
            return List.of();
        }
        if (any) {
            fields.add(field.toString());
            out.add(new Record(recordLine, fields));
        }
        return out;
    }
}
