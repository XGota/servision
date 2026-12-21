package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.sql.SQLException;
import java.time.Clock;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import ks.servision.backend.ManageViews.MenuBody;
import ks.servision.backend.ManageViews.MenuCategory;
import ks.servision.backend.ManageViews.MenuItem;

/**
 * Menu categories and items. Deleting hides (deleted_at, and available = false for items) instead of removing,
 * because order lines keep their own name and price snapshots. Every change is audited in its own transaction.
 */
public final class MenuAdmin {
    static final long MAX_PRICE_E4 = 100_000_000L; // EUR 10,000
    private static final int MAX_NAME = 80;
    private static final int MAX_SORT = 1_000_000;
    private static final java.util.Set<String> VAT_LETTERS = java.util.Set.of("A", "C", "D", "E");

    private final DataSource ds;
    private final Clock clock;

    public MenuAdmin(DataSource ds, Clock clock) {
        this.ds = ds;
        this.clock = clock;
    }

    /** Categories and their items in menu order, without deleted ones. Unavailable items are included. */
    public MenuBody list(UUID venue) throws SQLException {
        try (var c = ds.getConnection()) {
            Map<UUID, MenuCategory> categories = new LinkedHashMap<>();
            Sql.query(c, "select id, name, name_en, sort_order from menu_category"
                    + " where venue_id = ? and deleted_at is null order by sort_order, name, id",
                    rs -> categories.put(rs.getObject(1, UUID.class), new MenuCategory(rs.getObject(1, UUID.class),
                            rs.getString(2), rs.getString(3), rs.getInt(4), new ArrayList<>())), venue);
            Sql.query(c, "select id, category_id, name, name_en, price_e4, vat_letter, available, sort_order from menu_item"
                    + " where venue_id = ? and deleted_at is null order by sort_order, name, id",
                    rs -> {
                        MenuItem item = item(rs);
                        MenuCategory category = categories.get(item.categoryId());
                        if (category != null) category.items().add(item);
                        return item;
                    }, venue);
            return new MenuBody(List.copyOf(categories.values()));
        }
    }

    public Reply createCategory(UUID venue, UUID actor, Body b) throws SQLException {
        return Body.guard(() -> {
            String nameSq = b.requiredText("nameSq", MAX_NAME);
            String nameEn = b.optionalText("nameEn", MAX_NAME);
            Long sortValue = b.integer("sortOrder", -MAX_SORT, MAX_SORT);
            int sort = sortValue == null ? 0 : sortValue.intValue();
            return Sql.tx(ds, c -> {
                UUID id = UUID.randomUUID();
                Sql.exec(c, "insert into menu_category (id, venue_id, name, name_en, sort_order) values (?, ?, ?, ?, ?)",
                        id, venue, nameSq, blankToNull(nameEn), sort);
                Auth.audit(c, clock.instant(), actor, "menu.category_create", venue,
                        Map.of("categoryId", id, "nameSq", nameSq));
                return Reply.created(category(c, venue, id));
            });
        });
    }

    public Reply updateCategory(UUID venue, UUID actor, UUID id, Body b) throws SQLException {
        return Body.guard(() -> {
            String nameSq = b.has("nameSq") ? b.requiredText("nameSq", MAX_NAME) : null;
            String nameEn = b.optionalText("nameEn", MAX_NAME);
            Long sort = b.integer("sortOrder", -MAX_SORT, MAX_SORT);
            return Sql.tx(ds, c -> {
                int n = Sql.exec(c, "update menu_category set name = coalesce(?, name),"
                        + " name_en = case when ? then ? else name_en end, sort_order = coalesce(?, sort_order)"
                        + " where id = ? and venue_id = ? and deleted_at is null",
                        nameSq, b.has("nameEn"), blankToNull(nameEn), sort == null ? null : sort.intValue(), id, venue);
                if (n == 0) return Reply.notFound("category_not_found");
                Auth.audit(c, clock.instant(), actor, "menu.category_update", venue, Map.of("categoryId", id));
                return Reply.ok(category(c, venue, id));
            });
        });
    }

    public Reply deleteCategory(UUID venue, UUID actor, UUID id) throws SQLException {
        return Sql.tx(ds, c -> {
            int n = Sql.exec(c, "update menu_category set deleted_at = ? where id = ? and venue_id = ? and deleted_at is null",
                    clock.instant(), id, venue);
            if (n == 0) return Reply.notFound("category_not_found");
            int hidden = Sql.exec(c, "update menu_item set deleted_at = ?, available = false"
                    + " where category_id = ? and deleted_at is null", clock.instant(), id);
            Auth.audit(c, clock.instant(), actor, "menu.category_delete", venue,
                    Map.of("categoryId", id, "itemsHidden", hidden));
            return Reply.noContent();
        });
    }

    public Reply createItem(UUID venue, UUID actor, Body b) throws SQLException {
        return Body.guard(() -> {
            UUID categoryId = b.uuid("categoryId");
            if (categoryId == null) throw new Body.Invalid("categoryId");
            String nameSq = b.requiredText("nameSq", MAX_NAME);
            String nameEn = b.optionalText("nameEn", MAX_NAME);
            long price = b.requiredInteger("priceE4", 0, MAX_PRICE_E4);
            String vat = vat(b, true);
            Boolean available = b.bool("available");
            Long sort = b.integer("sortOrder", -MAX_SORT, MAX_SORT);
            return Sql.tx(ds, c -> {
                if (!Sql.exists(c, "select 1 from menu_category where id = ? and venue_id = ? and deleted_at is null for share",
                        categoryId, venue)) {
                    return Reply.invalid("invalid_categoryId");
                }
                UUID id = UUID.randomUUID();
                Sql.exec(c, "insert into menu_item (id, venue_id, category_id, name, name_en, price_e4, vat_letter,"
                        + " available, sort_order) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        id, venue, categoryId, nameSq, blankToNull(nameEn), price, vat,
                        available == null || available, sort == null ? 0 : sort.intValue());
                Auth.audit(c, clock.instant(), actor, "menu.item_create", venue,
                        Map.of("itemId", id, "nameSq", nameSq, "priceE4", price));
                return Reply.created(item(c, venue, id));
            });
        });
    }

    public Reply updateItem(UUID venue, UUID actor, UUID id, Body b) throws SQLException {
        return Body.guard(() -> {
            UUID categoryId = b.uuid("categoryId");
            if (b.has("categoryId") && categoryId == null) throw new Body.Invalid("categoryId");
            String nameSq = b.has("nameSq") ? b.requiredText("nameSq", MAX_NAME) : null;
            String nameEn = b.optionalText("nameEn", MAX_NAME);
            Long price = b.integer("priceE4", 0, MAX_PRICE_E4);
            String vat = vat(b, false);
            Boolean available = b.bool("available");
            Long sort = b.integer("sortOrder", -MAX_SORT, MAX_SORT);
            return Sql.tx(ds, c -> {
                if (categoryId != null && !Sql.exists(c,
                        "select 1 from menu_category where id = ? and venue_id = ? and deleted_at is null for share",
                        categoryId, venue)) {
                    return Reply.invalid("invalid_categoryId");
                }
                int n = Sql.exec(c, "update menu_item set category_id = coalesce(?, category_id), name = coalesce(?, name),"
                        + " name_en = case when ? then ? else name_en end, price_e4 = coalesce(?, price_e4),"
                        + " vat_letter = coalesce(?, vat_letter), available = coalesce(?, available),"
                        + " sort_order = coalesce(?, sort_order)"
                        + " where id = ? and venue_id = ? and deleted_at is null",
                        categoryId, nameSq, b.has("nameEn"), blankToNull(nameEn), price, vat, available,
                        sort == null ? null : sort.intValue(), id, venue);
                if (n == 0) return Reply.notFound("item_not_found");
                Auth.audit(c, clock.instant(), actor, "menu.item_update", venue, Map.of("itemId", id));
                return Reply.ok(item(c, venue, id));
            });
        });
    }

    public Reply deleteItem(UUID venue, UUID actor, UUID id) throws SQLException {
        return Sql.tx(ds, c -> {
            int n = Sql.exec(c, "update menu_item set deleted_at = ?, available = false"
                    + " where id = ? and venue_id = ? and deleted_at is null", clock.instant(), id, venue);
            if (n == 0) return Reply.notFound("item_not_found");
            Auth.audit(c, clock.instant(), actor, "menu.item_delete", venue, Map.of("itemId", id));
            return Reply.noContent();
        });
    }

    private static String vat(Body b, boolean required) {
        JsonNode v = b.raw("vatLetter");
        if (v == null || v.isNull()) {
            if (required) throw new Body.Invalid("vatLetter");
            return null;
        }
        if (!v.isTextual() || !VAT_LETTERS.contains(v.asText())) throw new Body.Invalid("vatLetter");
        return v.asText();
    }

    private static String blankToNull(String s) {
        return s == null || s.isEmpty() ? null : s;
    }

    private static MenuCategory category(java.sql.Connection c, UUID venue, UUID id) throws SQLException {
        return Sql.first(c, "select id, name, name_en, sort_order from menu_category where id = ? and venue_id = ?",
                rs -> new MenuCategory(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getInt(4), List.of()),
                id, venue);
    }

    private static MenuItem item(java.sql.Connection c, UUID venue, UUID id) throws SQLException {
        return Sql.first(c, "select id, category_id, name, name_en, price_e4, vat_letter, available, sort_order"
                + " from menu_item where id = ? and venue_id = ?", MenuAdmin::item, id, venue);
    }

    private static MenuItem item(java.sql.ResultSet rs) throws SQLException {
        return new MenuItem(rs.getObject(1, UUID.class), rs.getObject(2, UUID.class), rs.getString(3), rs.getString(4),
                rs.getLong(5), rs.getString(6), rs.getBoolean(7), rs.getInt(8));
    }
}
