package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Menu CRUD: sq/en names, price, VAT, availability, soft delete, permissions and audit. */
class MenuIT {
    static final String MAKIATO = "00000000-0000-4000-8000-000000000401";
    static final String KAFE = "00000000-0000-4000-8000-000000000301";
    Harness h;
    String menu = "/api/venues/" + VENUE + "/menu";

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
    }

    @AfterEach
    void stop() {
        h.close();
    }

    JsonNode guestMenu() throws Exception {
        return h.get("/api/guest/" + token(1)).body().get("menu");
    }

    boolean guestHas(String name) throws Exception {
        for (JsonNode c : guestMenu()) for (JsonNode i : c.get("items")) if (i.get("name").asText().equals(name)) return true;
        return false;
    }

    @Test
    void anyMemberReadsTheMenuWithBothNamesAndUnavailableItems() throws Exception {
        h.update("update menu_item set available = false where id = ?::uuid", MAKIATO);
        for (String t : new String[] {h.owner(), h.arta()}) {
            Resp r = h.get(t, menu);
            assertEquals(200, r.status());
            JsonNode kafe = r.body().at("/categories/0");
            assertEquals("Kafe", kafe.get("nameSq").asText());
            assertEquals("Coffee", kafe.get("nameEn").asText());
            assertEquals(3, kafe.get("items").size());
            JsonNode makiato = kafe.at("/items/0");
            assertEquals("Makiato", makiato.get("nameSq").asText());
            assertEquals("Macchiato", makiato.get("nameEn").asText());
            assertEquals(10000, makiato.get("priceE4").asLong());
            assertEquals("E", makiato.get("vatLetter").asText());
            assertEquals(false, makiato.get("available").asBoolean(), "unavailable items are listed for the owner");
        }
        assertEquals(403, h.get(h.otherOwner(), menu).status());
    }

    @Test
    void ownerCreatesEditsAndHidesItemsAndTheGuestMenuFollows() throws Exception {
        String owner = h.owner();
        Resp cat = h.post(owner, menu + "/categories", "{\"nameSq\":\"Ushqim\",\"nameEn\":\"Food\",\"sortOrder\":3}");
        assertEquals(201, cat.status());
        String catId = cat.body().get("id").asText();
        assertEquals("Food", cat.body().get("nameEn").asText());

        Resp item = h.post(owner, menu + "/items", "{\"categoryId\":\"" + catId
                + "\",\"nameSq\":\"Pica\",\"nameEn\":\"Pizza\",\"priceE4\":55000,\"vatLetter\":\"E\"}");
        assertEquals(201, item.status());
        String id = item.body().get("id").asText();
        assertTrue(item.body().get("available").asBoolean(), "available by default");
        assertTrue(guestHas("Pica"));

        // partial update: only what is sent changes
        Resp upd = h.put(owner, menu + "/items/" + id, "{\"priceE4\":60000,\"available\":false}");
        assertEquals(200, upd.status());
        assertEquals(60000, upd.body().get("priceE4").asLong());
        assertEquals("Pizza", upd.body().get("nameEn").asText());
        assertEquals(false, guestHas("Pica"), "unavailable items leave the guest menu");
        assertEquals(422, h.post("/api/guest/" + token(1) + "/orders", GuestIT.order(id, "1")).status());
        assertEquals(200, h.put(owner, menu + "/items/" + id, "{\"available\":true,\"nameEn\":null}").status());
        assertEquals(true, h.get(owner, menu).body().at("/categories/2/items/0/nameEn").isNull(), "explicit null clears");

        // an order snapshots name and price; deleting the item hides it but keeps the order line
        assertEquals(201, h.post("/api/guest/" + token(1) + "/orders", GuestIT.order(id, "2")).status());
        assertEquals(204, h.delete(owner, menu + "/items/" + id).status());
        assertEquals(false, guestHas("Pica"));
        assertEquals(1, h.count("select count(*) from order_line where name_snapshot = 'Pica' and unit_price_e4_snapshot = 60000"));
        assertEquals(1, h.count("select count(*) from menu_item where id = ?::uuid and deleted_at is not null and not available", id));
        assertEquals(404, h.put(owner, menu + "/items/" + id, "{\"available\":true}").status(), "a deleted item cannot come back");
        assertEquals(404, h.delete(owner, menu + "/items/" + id).status());
        assertEquals(0, h.get(owner, menu).body().at("/categories/2/items").size());

        // deleting a category hides it and its items
        assertEquals(204, h.delete(owner, menu + "/categories/" + KAFE).status());
        assertEquals(1, h.get(owner, menu).body().get("categories").size() - 1, "Kafe is gone, Pije and Ushqim remain");
        assertEquals(false, guestHas("Espresso"));
        assertEquals(404, h.put(owner, menu + "/categories/" + KAFE, "{\"nameSq\":\"x\"}").status());
        assertEquals(422, h.post(owner, menu + "/items", "{\"categoryId\":\"" + KAFE
                + "\",\"nameSq\":\"x\",\"priceE4\":1,\"vatLetter\":\"E\"}").status(), "no items in a deleted category");
    }

    @Test
    void invalidInputIsRejectedWithTheFieldName() throws Exception {
        String owner = h.owner();
        String ok = "\"categoryId\":\"" + KAFE + "\",\"nameSq\":\"X\",\"priceE4\":100,\"vatLetter\":\"E\"";
        assertEquals(201, h.post(owner, menu + "/items", "{" + ok + "}").status());
        assertEquals("invalid_priceE4", h.post(owner, menu + "/items", "{" + ok.replace("100", "-1") + "}").body().get("error").asText());
        assertEquals("invalid_priceE4", h.post(owner, menu + "/items", "{" + ok.replace("100", "1.5") + "}").body().get("error").asText());
        assertEquals("invalid_vatLetter", h.post(owner, menu + "/items", "{" + ok.replace("\"E\"", "\"Z\"") + "}").body().get("error").asText());
        assertEquals("invalid_nameSq", h.post(owner, menu + "/items", "{" + ok.replace("\"X\"", "\"  \"") + "}").body().get("error").asText());
        assertEquals("invalid_categoryId", h.post(owner, menu + "/items", "{" + ok.replace(KAFE, "00000000-0000-4000-8000-0000000009aa") + "}").body().get("error").asText());
        assertEquals(400, h.post(owner, menu + "/items", "[1]").status());
        assertEquals(400, h.post(owner, menu + "/categories", "nope").status());
        assertEquals(422, h.post(owner, menu + "/categories", "{}").status());
    }

    @Test
    void managersEditAndWaitersAndOtherVenuesCannot() throws Exception {
        String body = "{\"nameSq\":\"Vera\"}";
        assertEquals(201, h.post(h.manager("4321"), menu + "/categories", body).status());
        assertEquals(403, h.post(h.arta(), menu + "/categories", body).status());
        assertEquals(403, h.put(h.arta(), menu + "/items/" + MAKIATO, "{\"available\":false}").status());
        assertEquals(403, h.delete(h.arta(), menu + "/items/" + MAKIATO).status());
        String other = h.otherOwner();
        assertEquals(403, h.post(other, menu + "/categories", body).status());
        assertEquals(403, h.put(other, menu + "/items/" + MAKIATO, "{\"available\":false}").status());
        // another venue's owner cannot reach this venue's item through their own venue's path either
        assertEquals(404, h.put(other, "/api/venues/" + Harness.OTHER_VENUE + "/menu/items/" + MAKIATO, "{\"available\":false}").status());
    }

    @Test
    void everyChangeIsAudited() throws Exception {
        String owner = h.owner();
        String cat = h.post(owner, menu + "/categories", "{\"nameSq\":\"Vera\"}").body().get("id").asText();
        h.put(owner, menu + "/categories/" + cat, "{\"nameSq\":\"Vere\"}");
        String item = h.post(owner, menu + "/items", "{\"categoryId\":\"" + cat + "\",\"nameSq\":\"Vino\",\"priceE4\":1,\"vatLetter\":\"E\"}")
                .body().get("id").asText();
        h.put(owner, menu + "/items/" + item, "{\"priceE4\":2}");
        h.delete(owner, menu + "/items/" + item);
        h.delete(owner, menu + "/categories/" + cat);
        assertEquals(java.util.List.of("menu.category_create", "menu.category_update", "menu.item_create", "menu.item_update",
                "menu.item_delete", "menu.category_delete"),
                h.strings("select action from audit_log where action like 'menu.%' order by id"));
        assertEquals(6, h.count("select count(*) from audit_log where action like 'menu.%' and actor_user_id = ?::uuid and venue_id = ?::uuid",
                Harness.DRITA, VENUE));
    }

    @Test
    void deletedItemsAndItemsInDeletedCategoriesAreNeverShownOrOrderable() throws Exception {
        // however the rows got there: deleted_at alone hides an item, and a deleted category hides all its items
        String espresso = "00000000-0000-4000-8000-000000000402";
        h.update("update menu_item set deleted_at = now() where id = ?::uuid", MAKIATO); // still available = true
        h.update("update menu_category set deleted_at = now() where id = '00000000-0000-4000-8000-000000000302'::uuid");
        assertEquals(false, guestHas("Makiato"));
        assertEquals(false, guestHas("Birrë Peja"), "its category is deleted, the item itself is available");
        assertEquals(true, guestHas("Espresso"));
        Resp deletedItem = h.post("/api/guest/" + token(1) + "/orders", GuestIT.order(MAKIATO, "1"));
        assertEquals(422, deletedItem.status());
        assertEquals("unknown_menu_item", deletedItem.body().get("error").asText());
        assertEquals(422, h.post("/api/guest/" + token(1) + "/orders", GuestIT.order("00000000-0000-4000-8000-000000000405", "1")).status());
        assertEquals(201, h.post("/api/guest/" + token(1) + "/orders", GuestIT.order(espresso, "1")).status());
    }

    @Test
    void anItemCannotJoinACategoryThatIsBeingDeleted() throws Exception {
        String owner = h.owner();
        String cat = h.post(owner, menu + "/categories", "{\"nameSq\":\"Vera\"}").body().get("id").asText();
        String newItem = "{\"categoryId\":\"" + cat + "\",\"nameSq\":\"Vino\",\"priceE4\":1,\"vatLetter\":\"E\"}";
        // a deleting transaction holds the category row; the creation waits for it and then finds the category gone
        try (var c = h.ds.getConnection()) {
            c.setAutoCommit(false);
            try (var st = c.createStatement()) {
                st.executeUpdate("update menu_category set deleted_at = now() where id = '" + cat + "'::uuid");
                var create = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
                    try {
                        return h.post(owner, menu + "/items", newItem);
                    } catch (Exception e) {
                        throw new IllegalStateException(e);
                    }
                });
                Thread.sleep(300);
                assertEquals(false, create.isDone(), "waiting for the category lock");
                c.commit();
                Resp r = create.get(5, java.util.concurrent.TimeUnit.SECONDS);
                assertEquals(422, r.status());
                assertEquals("invalid_categoryId", r.body().get("error").asText());
            }
        }
        assertEquals(0, h.count("select count(*) from menu_item where category_id = ?::uuid", cat));
    }
}
