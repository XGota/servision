package ks.servision.backend;

import static ks.servision.backend.Harness.DRITA;
import static ks.servision.backend.Harness.DRITA_EMAIL;
import static ks.servision.backend.Harness.DRITA_PASSWORD;
import static ks.servision.backend.Harness.OPS;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.ownerBody;
import static ks.servision.backend.Harness.tableId;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The admin APIs: creating a venue and its owner, listing, pairing codes, menu CSV import, incidents, audit. */
class AdminApiIT {
    static final String VENUES = "/api/admin/venues";

    Harness h;
    TestClock clock;
    String admin;

    @BeforeEach
    void start() throws Exception {
        clock = new TestClock();
        h = Harness.start(Settings.withoutEscalation().withAuth(
                AuthSettings.forTests().withClock(clock).withStationHeartbeat(Duration.ofMillis(200))));
        admin = h.admin(clock.instant());
    }

    @AfterEach
    void stop() {
        h.close();
    }

    static ObjectNode venueBody(String name, String ownerName, String email) {
        ObjectNode b = Json.MAPPER.createObjectNode().put("name", name);
        b.putObject("owner").put("displayName", ownerName).put("email", email);
        return b;
    }

    Resp create(ObjectNode body) throws Exception {
        return h.post(admin, VENUES, body.toString());
    }

    /** Raw request with a text/csv body. */
    Resp csv(String token, String venue, String query, byte[] body) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(h.base + VENUES + "/" + venue + "/menu/import" + query))
                .header("Content-Type", "text/csv; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofByteArray(body));
        if (token != null) b.header("Authorization", "Bearer " + token);
        HttpResponse<String> r = h.http.send(b.build(), HttpResponse.BodyHandlers.ofString());
        return new Resp(r.statusCode(), r.body().isEmpty() ? null : Json.MAPPER.readTree(r.body()), r);
    }

    Resp csv(String venue, String query, String text) throws Exception {
        return csv(admin, venue, query, text.getBytes(StandardCharsets.UTF_8));
    }

    // ---- creating a venue ----

    @Test
    void aNewVenueGetsAnOwnerWhoCanSignInWithTheTemporaryPasswordShownOnce() throws Exception {
        ObjectNode body = venueBody("Bar Diellit", "Besa Krasniqi", "Besa.Krasniqi@Example.test");
        var tables = body.putArray("tables");
        tables.addObject().put("name", "A1").put("area", "Terasa").put("seats", 2);
        tables.addObject().put("name", "A2").put("area", "terasa");
        tables.addObject().put("name", "B1");

        // watch stdout and stderr while the venue is created: the password must not be logged
        PrintStream out = System.out;
        PrintStream err = System.err;
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        PrintStream tee = new PrintStream(captured, true, StandardCharsets.UTF_8);
        Resp r;
        try {
            System.setOut(tee);
            System.setErr(tee);
            r = create(body);
        } finally {
            System.setOut(out);
            System.setErr(err);
        }
        assertEquals(201, r.status(), String.valueOf(r.body()));

        JsonNode venue = r.body().get("venue");
        String venueId = venue.get("id").asText();
        assertEquals("Bar Diellit", venue.get("name").asText());
        assertEquals("Europe/Belgrade", venue.get("timezone").asText());
        assertTrue(venue.get("staffCode").asText().matches("[2-9A-HJKMNP-Z]{6}"), venue.get("staffCode").asText());

        JsonNode owner = r.body().get("owner");
        String password = owner.get("temporaryPassword").asText();
        assertTrue(password.length() >= 16, password);
        assertFalse(owner.get("existingUser").asBoolean());
        assertEquals("besa.krasniqi@example.test", owner.get("email").asText());

        assertEquals(3, r.body().get("tables").size());
        assertEquals(2, r.body().at("/tables/0/seats").asInt());
        assertEquals(4, r.body().at("/tables/2/seats").asInt(), "default seats");
        assertEquals("Terasa", r.body().at("/tables/1/area").asText(), "areas are matched ignoring case");
        assertEquals("Salla", r.body().at("/tables/2/area").asText(), "default area");
        assertEquals(2, h.count("select count(*) from area where venue_id = ?::uuid", venueId));
        String qr = r.body().at("/tables/0/qrToken").asText();
        assertEquals(32, qr.length());
        assertEquals(3, h.count("select count(distinct qr_token) from dining_table where venue_id = ?::uuid", venueId));

        // the guest page works for the new venue's table, and the table starts free
        Resp guest = h.get("/api/guest/" + qr);
        assertEquals(200, guest.status());
        assertEquals("Bar Diellit", guest.body().at("/venue/name").asText());
        assertEquals("A1", guest.body().at("/table/name").asText());

        // the owner signs in with the e-mail in any case and the temporary password
        Resp login = h.post("/api/auth/owner", ownerBody("BESA.KRASNIQI@example.test", password));
        assertEquals(200, login.status());
        assertEquals("owner", login.body().at("/memberships/0/role").asText());
        assertEquals(venueId, login.body().at("/memberships/0/venueId").asText());
        String token = login.body().get("token").asText();
        assertEquals(3, h.get(token, "/api/venues/" + venueId + "/tables").body().size());
        assertEquals(403, h.get(token, "/api/venues/" + VENUE + "/tables").status());
        assertEquals(403, h.get(token, "/api/admin/venues").status(), "an owner is not an admin");
        assertEquals(401, h.post("/api/auth/owner", ownerBody("besa.krasniqi@example.test", "wrong")).status());

        // only the hash is stored; the password is in the response and nowhere else
        assertTrue(h.strings("select password_hash from app_user where lower(email) = 'besa.krasniqi@example.test'").get(0)
                .startsWith("pbkdf2-sha256$"));
        assertEquals(0, h.count("select count(*) from audit_log where details::text like '%' || ? || '%'", password));
        assertEquals(0, h.count("select count(*) from app_user where password_hash like '%' || ? || '%'", password));
        assertFalse(captured.toString(StandardCharsets.UTF_8).contains(password), "the password was written to a log");

        // one audit row, by the admin, for the new venue
        assertEquals(1, h.count("select count(*) from audit_log where action = 'admin.venue_create' and actor_user_id = ?::uuid"
                + " and venue_id = ?::uuid", OPS, venueId));
        JsonNode details = Json.MAPPER.readTree(h.strings("select details::text from audit_log where action = 'admin.venue_create'").get(0));
        assertEquals("Bar Diellit", details.get("name").asText());
        assertEquals(3, details.get("tables").asInt());
        assertEquals(owner.get("userId").asText(), details.get("ownerUserId").asText());
    }

    @Test
    void temporaryPasswordsAreLongRandomAndDifferentEachTime() throws Exception {
        String a = create(venueBody("A Bar", "A", "a@x.test")).body().at("/owner/temporaryPassword").asText();
        String b = create(venueBody("B Bar", "B", "b@x.test")).body().at("/owner/temporaryPassword").asText();
        assertTrue(a.length() >= 16 && b.length() >= 16);
        assertNotEquals(a, b);
        assertTrue(PlatformAdmin.temporaryPassword().matches("[A-HJKMNP-Za-hjkmnp-z2-9]{20}"));
    }

    @Test
    void anExistingEmailGainsAnOwnerMembershipAndNoPassword() throws Exception {
        Resp r = create(venueBody("Kafe Dy", "Someone Else", DRITA_EMAIL.toUpperCase()));
        assertEquals(201, r.status(), String.valueOf(r.body()));
        assertTrue(r.body().at("/owner/existingUser").asBoolean());
        assertTrue(r.body().at("/owner/temporaryPassword").isNull());
        assertEquals(DRITA, r.body().at("/owner/userId").asText());
        assertEquals("Drita", r.body().at("/owner/displayName").asText(), "the existing name is kept");

        // her password is unchanged and she now owns two venues
        Resp login = h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD));
        assertEquals(200, login.status());
        assertEquals(2, login.body().get("memberships").size());
        assertEquals(1, h.count("select count(*) from app_user where lower(email) = ?", DRITA_EMAIL));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'admin.venue_create'"
                + " and details->>'existingUser' = 'true'"));
    }

    @Test
    void aDisabledUsersEmailIsRefusedAndNothingIsCreated() throws Exception {
        assertEquals(200, h.post(admin, "/api/admin/users/" + DRITA + "/disable", "").status());
        long venues = h.count("select count(*) from venue");
        Resp r = create(venueBody("Kafe Tre", "Drita", DRITA_EMAIL));
        assertEquals(409, r.status());
        assertEquals("user_disabled", r.body().get("error").asText());
        assertEquals(venues, h.count("select count(*) from venue"));
    }

    @Test
    void staffCodeAndTimezoneAreCheckedAndTheCodeIsUnique() throws Exception {
        ObjectNode body = venueBody("Bar Kodi", "K", "k@x.test").put("staffCode", "kodi77").put("timezone", "Europe/Tirane");
        Resp r = create(body);
        assertEquals(201, r.status(), String.valueOf(r.body()));
        assertEquals("KODI77", r.body().at("/venue/staffCode").asText());
        assertEquals("Europe/Tirane", r.body().at("/venue/timezone").asText());

        long venues = h.count("select count(*) from venue");
        Resp taken = create(venueBody("Bar Kodi 2", "K2", "k2@x.test").put("staffCode", "kodi77"));
        assertEquals(409, taken.status());
        assertEquals("staff_code_taken", taken.body().get("error").asText());
        assertEquals(409, create(venueBody("Bar Kodi 3", "K3", "k3@x.test").put("staffCode", "liria")).status(), "the seeded code, any case");
        assertEquals(venues, h.count("select count(*) from venue"));
        assertEquals(0, h.count("select count(*) from app_user where email in ('k2@x.test', 'k3@x.test')"), "no half-made owner");

        for (String[] bad : new String[][] {{"staffCode", "ab"}, {"staffCode", "has space"}, {"timezone", "Mars/Olympus"},
                {"timezone", "+02:00"}, {"name", " "}}) {
            ObjectNode b = venueBody("Bar", "K", "bad@x.test").put(bad[0], bad[1]);
            Resp rr = create(b);
            assertEquals(422, rr.status(), bad[0] + "=" + bad[1]);
            assertEquals("invalid_" + bad[0], rr.body().get("error").asText());
        }
    }

    @Test
    void invalidBodiesAreRefused() throws Exception {
        assertEquals("invalid_owner", create(Json.MAPPER.createObjectNode().put("name", "X")).body().get("error").asText());
        assertEquals("invalid_email", create(venueBody("X", "Y", "not-an-email")).body().get("error").asText());
        assertEquals("invalid_displayName", create(venueBody("X", "", "y@x.test")).body().get("error").asText());
        ObjectNode dup = venueBody("X", "Y", "y@x.test");
        var dupTables = dup.putArray("tables");
        dupTables.addObject().put("name", "T1");
        dupTables.addObject().put("name", "t1");
        assertEquals("invalid_tables", create(dup).body().get("error").asText());
        ObjectNode seats = venueBody("X", "Y", "y@x.test");
        seats.putArray("tables").addObject().put("name", "T1").put("seats", 0);
        assertEquals("invalid_tables", create(seats).body().get("error").asText());
        assertEquals(400, h.post(admin, VENUES, "[]").status());
        assertEquals(400, h.post(admin, VENUES, "not json").status());
        assertEquals(1, h.count("select count(*) from venue"), "only the seeded venue");
    }

    // ---- listing ----

    @Test
    void listAndDetailShowOwnersStationsActivityAndIncidents() throws Exception {
        JsonNode created = create(venueBody("Bar Sapo", "Sapo", "sapo@x.test")).body();
        String newId = created.at("/venue/id").asText();

        // a station that was seen just now, one that is revoked
        JsonNode live = StationIT.pair(h, "Till 1");
        JsonNode gone = StationIT.pair(h, "Till 2");
        assertEquals(200, h.post(h.owner(), "/api/venues/" + VENUE + "/stations/" + gone.get("stationId").asText() + "/revoke", "").status());
        // the seeded tables date from the real clock: put them on the fake one so none counts as stuck
        h.update("update table_state set since = ?::timestamptz", clock.instant().toString());
        h.update("update task set status = 'escalated' where id = ?::uuid", Harness.TASK_CALL_T3);
        h.update("update task set created_at = ?::timestamptz where id = ?::uuid", clock.instant().minusSeconds(600).toString(), Harness.TASK_CALL_T3);

        Resp list = h.get(admin, VENUES);
        assertEquals(200, list.status());
        assertEquals(2, list.body().size());
        JsonNode liria = byId(list.body(), VENUE);
        assertEquals("Kafe Liria", liria.get("name").asText());
        assertEquals("LIRIA", liria.get("staffCode").asText());
        assertEquals(1, liria.get("owners").size());
        assertEquals("drita@kafeliria.test", liria.at("/owners/0/email").asText());
        assertEquals(1, liria.at("/stations/online").asInt());
        assertEquals(0, liria.at("/stations/stale").asInt());
        assertEquals(1, liria.at("/stations/revoked").asInt());
        assertFalse(liria.get("lastActivity").isNull(), "the seed has tasks");
        assertEquals(1, liria.get("openIncidents").asInt(), "the escalated task");
        JsonNode sapo = byId(list.body(), newId);
        assertEquals("sapo@x.test", sapo.at("/owners/0/email").asText());
        assertTrue(sapo.get("lastActivity").isNull());
        assertEquals(0, sapo.get("openIncidents").asInt());
        assertEquals(0, sapo.at("/stations/online").asInt());

        Resp detail = h.get(admin, VENUES + "/" + VENUE);
        assertEquals(200, detail.status());
        assertEquals(8, detail.body().get("tables").asInt());
        assertEquals(h.count("select count(*) from menu_item where venue_id = ?::uuid and deleted_at is null", VENUE),
                detail.body().get("menuItems").asLong());
        assertEquals(3, detail.body().get("members").size(), "the owner and two waiters");
        assertEquals("owner", detail.body().at("/members/0/role").asText());
        assertEquals(2, detail.body().get("stations").size());
        assertEquals(1, detail.body().at("/incidents").size());
        assertEquals("task_escalated", detail.body().at("/incidents/0/kind").asText());
        assertEquals(404, h.get(admin, VENUES + "/" + Harness.OTHER_VENUE).status());
        assertEquals(404, h.get(admin, VENUES + "/00000000-0000-4000-8000-0000000009aa").status());
        // a time in the future makes the live station stale
        clock.advance(Duration.ofMinutes(6));
        assertEquals(1, byId(h.get(admin, VENUES).body(), VENUE).at("/stations/stale").asInt());
        assertEquals(0, byId(h.get(admin, VENUES).body(), VENUE).at("/stations/online").asInt());
    }

    static JsonNode byId(JsonNode list, String id) {
        for (JsonNode n : list) if (n.get("id").asText().equals(id)) return n;
        throw new AssertionError("no venue " + id + " in " + list);
    }

    // ---- pairing codes ----

    @Test
    void anAdminCreatesAPairingCodeForAnyVenueAndAStationPairsWithIt() throws Exception {
        String newId = create(venueBody("Bar Kodi", "K", "k@x.test")).body().at("/venue/id").asText();
        Resp code = h.post(admin, VENUES + "/" + newId + "/pairing-codes", "");
        assertEquals(201, code.status(), String.valueOf(code.body()));
        assertTrue(code.body().get("code").asText().matches("[2-9A-HJKMNP-Z]{8}"));
        assertEquals("2026-10-31T12:15:00Z", code.body().get("expiresAt").asText());
        Resp paired = h.post("/api/stations/pair",
                StationIT.pairBody(code.body().get("code").asText(), StationIT.pem(StationIT.der()), "Till"));
        assertEquals(201, paired.status());
        assertEquals(newId, paired.body().get("venueId").asText());
        assertEquals(1, h.count("select count(*) from audit_log where action = 'station.pairing_code' and actor_user_id = ?::uuid"
                + " and venue_id = ?::uuid", OPS, newId));
        Resp missing = h.post(admin, VENUES + "/00000000-0000-4000-8000-0000000009aa/pairing-codes", "");
        assertEquals(404, missing.status());
        assertEquals("venue_not_found", missing.body().get("error").asText());
    }

    // ---- menu CSV ----

    static final String GOOD = "﻿name_sq,category,price,vat,name_en,available\r\n"
            + "\"Kafe, e madhe\",Kafe,\"1,50\",E,\"Big, coffee\",po\r\n"
            + "Çaj,pije,1.5,D,Tea,1\r\n"
            + "Sodë,Pije,1,D,,jo\r\n"
            + "Sanduiç,Ushqim,\"3,2500\",E,,true\r\n"
            + "Byrek,USHQIM,2,A,,\r\n";

    long menuItems() throws Exception {
        return h.count("select count(*) from menu_item");
    }

    long categories() throws Exception {
        return h.count("select count(*) from menu_category");
    }

    @Test
    void aDryRunReportsEveryBadRowByLineAndColumnAndWritesNothing() throws Exception {
        String text = "﻿category,name_sq,name_en,price,vat,available\r\n"          // 1
                + "Kafe,\"Kafe, e madhe\",,\"1,50\",E,true\r\n"                           // 2 fine
                + "Kafe,Makiato,,1,50,E,true\r\n"                                        // 3 unquoted decimal comma: 7 columns
                + "Pije,Bira,,\"2,12345\",E,true\r\n"                                    // 4 too many decimals
                + "Pije,Limonadë,,-1,E,true\r\n"                                         // 5 negative
                + "Ushqim,\"Sanduiç\nme djathë\",,\"3,00\",E,true\r\n"                   // 6-7 fine, multi-line
                + "Ushqim,Pica,,\"4,00\",X,true\r\n"                                     // 8 bad VAT
                + "Ushqim,Byrek,,abc,Z,maybe\r\n";                                       // 9 three problems
        long items = menuItems();
        long cats = categories();
        Resp r = csv(VENUE, "?dryRun=true", text);
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertFalse(r.body().get("ok").asBoolean());
        assertTrue(r.body().get("dryRun").asBoolean());
        assertFalse(r.body().get("applied").asBoolean());
        assertEquals(7, r.body().get("rows").asInt());
        assertEquals(0, r.body().get("itemsToCreate").asInt());
        List<String> found = new ArrayList<>();
        for (JsonNode e : r.body().get("errors")) {
            found.add(e.get("line").asInt() + ":" + (e.get("column").isNull() ? "-" : e.get("column").asText()));
            assertFalse(e.get("message").asText().isEmpty());
        }
        assertEquals(List.of("3:-", "4:price", "5:price", "8:vat", "9:price", "9:vat", "9:available"), found);
        assertEquals(items, menuItems());
        assertEquals(cats, categories());

        // the same file applied is refused as a whole
        Resp apply = csv(VENUE, "?dryRun=false", text);
        assertEquals(422, apply.status());
        assertFalse(apply.body().get("ok").asBoolean());
        assertFalse(apply.body().get("applied").asBoolean());
        assertEquals(items, menuItems());
        assertEquals(cats, categories(), "Ushqim was not created");
    }

    @Test
    void aGoodFileDryRunCountsWhatItWouldCreateAndDefaultsToADryRun() throws Exception {
        long items = menuItems();
        long cats = categories();
        for (String query : new String[] {"?dryRun=true", ""}) {
            Resp r = csv(VENUE, query, GOOD);
            assertEquals(200, r.status(), String.valueOf(r.body()));
            assertTrue(r.body().get("ok").asBoolean());
            assertTrue(r.body().get("dryRun").asBoolean());
            assertFalse(r.body().get("applied").asBoolean());
            assertEquals(5, r.body().get("rows").asInt());
            assertEquals(5, r.body().get("itemsToCreate").asInt());
            assertEquals(1, r.body().get("categoriesToCreate").asInt(), "Kafe and Pije exist (any case); Ushqim is new");
            assertEquals(0, r.body().get("errors").size());
        }
        assertEquals(items, menuItems());
        assertEquals(cats, categories());
    }

    @Test
    void applyWritesCategoriesAndItemsAppendedAndTouchesNothingElse() throws Exception {
        Resp before = h.get(h.owner(), "/api/venues/" + VENUE + "/menu");
        int kafeItems = before.body().at("/categories/0/items").size();
        int maxSort = h.strings("select max(sort_order) from menu_item where category_id = '00000000-0000-4000-8000-000000000301'")
                .stream().mapToInt(Integer::parseInt).max().getAsInt();
        long items = menuItems();
        long cats = categories();

        Resp r = csv(VENUE, "?dryRun=false", GOOD);
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertTrue(r.body().get("ok").asBoolean());
        assertTrue(r.body().get("applied").asBoolean());
        assertFalse(r.body().get("dryRun").asBoolean());
        assertEquals(5, r.body().get("itemsToCreate").asInt());
        assertEquals(1, r.body().get("categoriesToCreate").asInt());
        assertEquals(items + 5, menuItems());
        assertEquals(cats + 1, categories());
        assertEquals(1, h.count("select count(*) from menu_category where lower(name) = 'pije' and venue_id = ?::uuid", VENUE));

        JsonNode menu = h.get(h.owner(), "/api/venues/" + VENUE + "/menu").body();
        JsonNode kafe = menu.at("/categories/0");
        assertEquals(kafeItems + 1, kafe.get("items").size());
        JsonNode big = kafe.get("items").get(kafeItems);
        assertEquals("Kafe, e madhe", big.get("nameSq").asText());
        assertEquals("Big, coffee", big.get("nameEn").asText());
        assertEquals(15000, big.get("priceE4").asLong());
        assertEquals("E", big.get("vatLetter").asText());
        assertTrue(big.get("available").asBoolean());
        assertEquals(maxSort + 1, big.get("sortOrder").asInt(), "appended after the category's last item");
        JsonNode pije = menu.at("/categories/1");
        JsonNode tea = null;
        JsonNode water = null;
        for (JsonNode i : pije.get("items")) {
            if (i.get("nameSq").asText().equals("Çaj")) tea = i;
            if (i.get("nameSq").asText().equals("Sodë")) water = i;
        }
        assertEquals(15000, tea.get("priceE4").asLong(), "1.5");
        assertEquals("D", tea.get("vatLetter").asText());
        assertTrue(tea.get("available").asBoolean(), "1");
        assertEquals(10000, water.get("priceE4").asLong());
        assertFalse(water.get("available").asBoolean(), "jo");
        JsonNode ushqim = menu.at("/categories/2");
        assertEquals("Ushqim", ushqim.get("nameSq").asText(), "named as in the first row that used it");
        assertEquals(2, ushqim.get("items").size());
        assertEquals(32500, ushqim.at("/items/0/priceE4").asLong());
        assertTrue(ushqim.at("/items/1/available").asBoolean(), "empty means available");
        assertEquals(1, ushqim.at("/items/0/sortOrder").asInt());
        assertEquals(2, ushqim.at("/items/1/sortOrder").asInt());
        assertTrue(menu.at("/categories/2/sortOrder").asInt() > menu.at("/categories/1/sortOrder").asInt());

        // the guest page shows the available ones
        Resp guest = h.get("/api/guest/" + Harness.token(1));
        assertTrue(guest.body().toString().contains("Sanduiç"));
        assertFalse(guest.body().toString().contains("Sodë"), "unavailable items stay off the guest page");

        // audit: who, what, and how many; the dry runs left a row too
        JsonNode d = Json.MAPPER.readTree(h.strings("select details::text from audit_log where action = 'admin.menu_import'"
                + " and venue_id = ?::uuid and actor_user_id = ?::uuid", VENUE, OPS).get(0));
        assertFalse(d.get("dryRun").asBoolean());
        assertTrue(d.get("ok").asBoolean());
        assertEquals(5, d.get("itemsToCreate").asInt());
    }

    @Test
    void applyIsAllOrNothingEvenWhenTheDatabaseFailsHalfway() throws Exception {
        // a row that passes validation but that the database refuses, after earlier rows were already inserted
        h.update("create function refuse_boom() returns trigger language plpgsql as $$ begin"
                + " if new.name = 'Boom' then raise exception 'boom'; end if; return new; end $$");
        h.update("create trigger refuse_boom before insert on menu_item for each row execute function refuse_boom()");
        long items = menuItems();
        long cats = categories();
        long audits = h.count("select count(*) from audit_log");
        Resp r = csv(VENUE, "?dryRun=false", "category,name_sq,price,vat\nNew cat,First,1,E\nKafe,Second,1,E\nNew cat,Boom,1,E\n");
        assertEquals(500, r.status());
        assertEquals(items, menuItems());
        assertEquals(cats, categories(), "the category made before the failure is gone too");
        assertEquals(audits, h.count("select count(*) from audit_log"));
        // the dry run of the same file is fine: the trigger is only reached when writing
        assertTrue(csv(VENUE, "?dryRun=true", "category,name_sq,price,vat\nNew cat,Boom,1,E\n").body().get("ok").asBoolean());
    }

    @Test
    void importRejectsBadRequestsAndOversizedOrNonUtf8Bodies() throws Exception {
        assertEquals(422, csv(VENUE, "?dryRun=maybe", GOOD).status());
        assertEquals("invalid_dryRun", csv(VENUE, "?dryRun=maybe", GOOD).body().get("error").asText());
        assertEquals(404, csv("00000000-0000-4000-8000-0000000009aa", "?dryRun=true", GOOD).status());

        Resp empty = csv(VENUE, "?dryRun=true", "");
        assertEquals(200, empty.status());
        assertFalse(empty.body().get("ok").asBoolean());
        assertEquals(1, empty.body().at("/errors/0/line").asInt());

        Resp noHeader = csv(VENUE, "?dryRun=true", "Kafe,Makiato,1,E\n");
        assertFalse(noHeader.body().get("ok").asBoolean());
        assertEquals("1", noHeader.body().at("/errors/0/line").asText());

        Resp latin1 = csv(admin, VENUE, "?dryRun=true", new byte[] {'c', 'a', 't', (byte) 0xE7, '\n'});
        assertEquals(422, latin1.status());
        assertEquals("invalid_encoding", latin1.body().get("error").asText());

        StringBuilder big = new StringBuilder("category,name_sq,price,vat\n");
        while (big.length() < MenuCsv.MAX_BYTES + 1000) big.append("Kafe,Makiato,1,E\n");
        Resp tooBig = csv(VENUE, "?dryRun=false", big.toString());
        assertEquals(413, tooBig.status());
        assertEquals("payload_too_large", tooBig.body().get("error").asText());
        assertEquals(0, h.count("select count(*) from menu_item where name = 'Makiato' and venue_id = ?::uuid", VENUE) - 1,
                "only the seeded Makiato");

        StringBuilder fits = new StringBuilder("category,name_sq,price,vat\n");
        while (fits.length() < MenuCsv.MAX_BYTES - 100) fits.append("Kafe,Makiato,1,E\n");
        assertEquals(200, csv(VENUE, "?dryRun=true", fits.toString()).status());
    }

    @Test
    void anotherVenuesCategoriesAreNotReused() throws Exception {
        String newId = create(venueBody("Bar Sapo", "Sapo", "sapo@x.test")).body().at("/venue/id").asText();
        Resp r = csv(newId, "?dryRun=false", "category,name_sq,price,vat\nKafe,Makiato,1,E\n");
        assertEquals(1, r.body().get("categoriesToCreate").asInt(), "Kafe exists at Liria, not here");
        assertEquals(1, h.count("select count(*) from menu_category where venue_id = ?::uuid", newId));
        assertEquals(1, h.count("select count(*) from menu_item where venue_id = ?::uuid", newId));
    }


    @Test
    void aSemicolonFileWithDecimalCommasImportsEndToEnd() throws Exception {
        String text = "\uFEFFcategory;name_sq;name_en;price;vat;available\r\nKafe;Cappuccino;;1,50;E;po\r\nPije;Limonadë;;2,25;D;1\r\n";
        Resp dry = csv(VENUE, "?dryRun=true", text);
        assertTrue(dry.body().get("ok").asBoolean(), String.valueOf(dry.body()));
        assertEquals(2, dry.body().get("itemsToCreate").asInt());
        assertEquals(200, csv(VENUE, "?dryRun=false", text).status());
        assertEquals(15000, h.count("select price_e4 from menu_item where name = 'Cappuccino'"));
        assertEquals(22500, h.count("select price_e4 from menu_item where name = 'Limonadë'"));
    }

    @Test
    void anUnquotedCommaDecimalInACommaFileGetsAHelpfulError() throws Exception {
        Resp r = csv(VENUE, "?dryRun=true", "category,name_sq,price,vat\nKafe,Cappuccino,1,50,E\n");
        assertFalse(r.body().get("ok").asBoolean());
        assertEquals(2, r.body().at("/errors/0/line").asInt());
        String message = r.body().at("/errors/0/message").asText();
        assertTrue(message.contains("quotes") && message.contains("';'"), message);
    }

    @Test
    void applyingTheSameFileAgainAddsNothing() throws Exception {
        assertEquals(200, csv(VENUE, "?dryRun=false", GOOD).status());
        long items = menuItems();
        long cats = categories();
        long audits = h.count("select count(*) from audit_log where action = 'admin.menu_import'");

        for (String query : new String[] {"?dryRun=true", "?dryRun=false"}) {
            Resp again = csv(VENUE, query, GOOD);
            assertEquals(200, again.status(), String.valueOf(again.body()));
            assertTrue(again.body().get("ok").asBoolean());
            assertEquals(0, again.body().get("itemsToCreate").asInt());
            assertEquals(0, again.body().get("categoriesToCreate").asInt());
            assertEquals(5, again.body().get("rows").asInt());
            assertEquals(5, again.body().get("skipped").size());
            assertEquals(2, again.body().at("/skipped/0/line").asInt());
            assertEquals("Kafe", again.body().at("/skipped/0/category").asText());
            assertEquals("Kafe, e madhe", again.body().at("/skipped/0/nameSq").asText());
            assertEquals(6, again.body().at("/skipped/4/line").asInt());
        }
        assertEquals(items, menuItems());
        assertEquals(cats, categories());
        assertEquals(audits + 2, h.count("select count(*) from audit_log where action = 'admin.menu_import'"));
    }

    @Test
    void onlyRowsAlreadyInTheMenuAreSkippedAndDeletedItemsDoNotCount() throws Exception {
        // Makiato is seeded in Kafe (any case matches); the same name in another category is a different dish
        String text = "category,name_sq,price,vat\nkafe, MAKIATO ,1,E\nPije,Makiato,1,E\nKafe,Doppio,2,E\n";
        Resp r = csv(VENUE, "?dryRun=false", text);
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals(1, r.body().get("skipped").size());
        assertEquals(2, r.body().at("/skipped/0/line").asInt());
        assertEquals(2, r.body().get("itemsToCreate").asInt());
        assertEquals(2, h.count("select count(*) from menu_item where name = 'Makiato' and venue_id = ?::uuid", VENUE));

        // deleting an item makes the name free again
        String id = h.strings("select id::text from menu_item where name = 'Doppio'").get(0);
        assertEquals(204, h.delete(h.owner(), "/api/venues/" + VENUE + "/menu/items/" + id).status());
        Resp again = csv(VENUE, "?dryRun=false", "category,name_sq,price,vat\nKafe,Doppio,2,E\n");
        assertEquals(1, again.body().get("itemsToCreate").asInt());
        assertEquals(0, again.body().get("skipped").size());
        assertEquals(1, h.count("select count(*) from menu_item where name = 'Doppio' and deleted_at is null"));
    }

    @Test
    void theSameDishTwiceInTheFileIsAnError() throws Exception {
        long items = menuItems();
        String text = "category,name_sq,price,vat\nKafe,Doppio,2,E\nPije,Doppio,2,E\nkafe,doppio,3,E\n";
        Resp r = csv(VENUE, "?dryRun=false", text);
        assertEquals(422, r.status());
        assertEquals(4, r.body().at("/errors/0/line").asInt());
        assertEquals("name_sq", r.body().at("/errors/0/column").asText());
        assertTrue(r.body().at("/errors/0/message").asText().contains("line 2"));
        assertEquals(items, menuItems());
    }

    @Test
    void anImportWaitsForAConcurrentCategoryDeleteAndNeverLeavesItemsInADeletedCategory() throws Exception {
        String kafe = "00000000-0000-4000-8000-000000000301";
        try (var c = h.ds.getConnection()) {
            c.setAutoCommit(false);
            try (var ps = c.prepareStatement("update menu_category set deleted_at = now() where id = ?::uuid")) {
                ps.setString(1, kafe);
                ps.executeUpdate(); // the delete is in flight, not committed
            }
            var pending = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
                try {
                    return csv(VENUE, "?dryRun=false", "category,name_sq,price,vat\nKafe,Doppio,2,E\n");
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            });
            Thread.sleep(500);
            assertFalse(pending.isDone(), "the import should wait for the delete");
            c.commit();
            Resp r = pending.get(10, java.util.concurrent.TimeUnit.SECONDS);
            assertEquals(200, r.status(), String.valueOf(r.body()));
            assertEquals(1, r.body().get("categoriesToCreate").asInt(), "the deleted category is not reused");
        }
        assertEquals(0, h.count("select count(*) from menu_item i join menu_category c on c.id = i.category_id"
                + " where i.name = 'Doppio' and c.deleted_at is not null"));
        assertEquals(1, h.count("select count(*) from menu_item i join menu_category c on c.id = i.category_id"
                + " where i.name = 'Doppio' and c.deleted_at is null and i.deleted_at is null"));
    }

    // ---- incidents ----

    @Test
    void incidentsAreDerivedAcrossVenues() throws Exception {
        JsonNode sapo = create(venueBody("Bar Sapo", "Sapo", "sapo@x.test").set("tables",
                Json.MAPPER.createArrayNode().add(Json.MAPPER.createObjectNode().put("name", "S1")))).body();
        String sapoId = sapo.at("/venue/id").asText();
        String sapoTable = sapo.at("/tables/0/id").asText();

        // two stations, seen now: no incident yet
        StationIT.pair(h, "Liria till");
        String code = h.post(admin, VENUES + "/" + sapoId + "/pairing-codes", "").body().get("code").asText();
        assertEquals(201, h.post("/api/stations/pair", StationIT.pairBody(code, StationIT.pem(StationIT.der()), "Sapo till")).status());
        // and a third that is revoked, which never counts
        JsonNode revoked = StationIT.pair(h, "Old till");
        h.post(h.owner(), "/api/venues/" + VENUE + "/stations/" + revoked.get("stationId").asText() + "/revoke", "");

        // everything calm: all seeded tables seated just now, no escalations
        h.update("update table_state set state = 'seated', previous_state = null, since = ?::timestamptz", clock.instant().toString());
        assertEquals(0, h.get(admin, "/api/admin/incidents").body().size());

        clock.advance(Duration.ofMinutes(30));
        String now = clock.instant().toString();
        h.update("update table_state set state = 'seated', previous_state = null, since = ?::timestamptz", now);
        // Liria: an escalated task, a table waiting for the bill for 20 minutes
        h.update("update task set status = 'escalated', escalation_level = 2, created_at = ?::timestamptz where id = ?::uuid",
                clock.instant().minusSeconds(25 * 60).toString(), Harness.TASK_CALL_T3);
        h.update("update table_state set state = 'bill_requested', since = ?::timestamptz where table_id = ?::uuid",
                clock.instant().minusSeconds(20 * 60).toString(), tableId(5));
        // a table over its limit only just: 9 minutes of 10 is not yet an incident
        h.update("update table_state set state = 'needs_clearing', since = ?::timestamptz where table_id = ?::uuid",
                clock.instant().minusSeconds(9 * 60).toString(), tableId(7));
        // Sapo: its only table needs clearing for 15 minutes
        h.update("update table_state set state = 'needs_clearing', since = ?::timestamptz where table_id = ?::uuid",
                clock.instant().minusSeconds(15 * 60).toString(), sapoTable);

        Resp r = h.get(admin, "/api/admin/incidents");
        assertEquals(200, r.status());
        List<String> kinds = new ArrayList<>();
        for (JsonNode i : r.body()) kinds.add(i.get("venueName").asText() + "/" + i.get("kind").asText());
        // oldest first: the station last seen 30 minutes ago, the task of 25 minutes, the table of 20, the table of 15
        assertEquals(List.of("Bar Sapo/station_offline", "Kafe Liria/station_offline", "Kafe Liria/task_escalated",
                "Kafe Liria/table_stuck", "Bar Sapo/table_stuck"), kinds, String.valueOf(r.body()));
        for (JsonNode i : r.body()) {
            assertFalse(i.get("since").isNull());
            assertFalse(i.get("details").isEmpty());
            assertEquals(i.get("venueId").asText().equals(VENUE) ? "Kafe Liria" : "Bar Sapo", i.get("venueName").asText());
        }
        JsonNode task = r.body().get(2);
        assertEquals(Harness.TASK_CALL_T3, task.at("/details/taskId").asText());
        assertEquals(2, task.at("/details/escalationLevel").asInt());
        assertEquals("T3", task.at("/details/tableName").asText());
        JsonNode stuck = r.body().get(3);
        assertEquals("T5", stuck.at("/details/tableName").asText());
        assertEquals("bill_requested", stuck.at("/details/state").asText());
        assertEquals(20, stuck.at("/details/minutes").asInt());
        assertEquals("needs_clearing", r.body().at("/4/details/state").asText());
        assertEquals(30, r.body().at("/0/details/minutes").asInt());

        // the venue list counts the same incidents
        JsonNode list = h.get(admin, VENUES).body();
        assertEquals(3, byId(list, VENUE).get("openIncidents").asInt());
        assertEquals(2, byId(list, sapoId).get("openIncidents").asInt());
        assertEquals(2, h.get(admin, VENUES + "/" + sapoId).body().get("incidents").size());

        // a venue's own threshold applies: Sapo allows 30 minutes, so its table is no longer stuck
        assertEquals(200, h.put(sapoOwner(sapo), "/api/venues/" + sapoId + "/settings", "{\"tableAlertMinutes\":30}").status());
        assertEquals(4, h.get(admin, "/api/admin/incidents").body().size());
    }

    String sapoOwner(JsonNode created) throws Exception {
        Resp login = h.post("/api/auth/owner", ownerBody(created.at("/owner/email").asText(),
                created.at("/owner/temporaryPassword").asText()));
        assertEquals(200, login.status());
        return login.body().get("token").asText();
    }

    // ---- disabling a user ----

    @Test
    void disablingAUserEndsTheirSessionsAndLogins() throws Exception {
        String owner = h.owner();
        String arta = h.arta();
        assertEquals(200, h.get(owner, "/api/me").status());
        Resp r = h.post(admin, "/api/admin/users/" + DRITA + "/disable", "");
        assertEquals(200, r.status(), String.valueOf(r.body()));
        assertEquals(DRITA, r.body().get("userId").asText());
        assertEquals(1, r.body().get("sessionsRevoked").asInt());
        assertEquals(401, h.get(owner, "/api/me").status());
        assertEquals(401, h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD)).status());
        assertEquals(200, h.get(arta, "/api/me").status(), "other users are untouched");
        assertEquals(200, h.post(admin, "/api/admin/users/" + DRITA + "/disable", "").status(), "idempotent");
        assertEquals(2, h.count("select count(*) from audit_log where action = 'admin.user_disable' and actor_user_id = ?::uuid", OPS));

        // a waiter too; their staff session ends
        assertEquals(200, h.post(admin, "/api/admin/users/" + Harness.ARTA + "/disable", "").status());
        assertEquals(401, h.get(arta, "/api/me").status());
        assertEquals(401, h.post("/api/auth/staff", Harness.staffBody(Harness.STAFF_CODE, "1234")).status());

        assertEquals(409, h.post(admin, "/api/admin/users/" + OPS + "/disable", "").status(), "not yourself");
        assertEquals(404, h.post(admin, "/api/admin/users/00000000-0000-4000-8000-0000000009aa/disable", "").status());
        assertEquals(200, h.get(admin, "/api/me").status());
    }


    static final String ADMIN_B = "00000000-0000-4000-8000-0000000009b1";

    void insertAdmin(String id, String email) throws Exception {
        h.update("insert into app_user (id, email, display_name, password_hash, totp_secret, is_admin)"
                + " values (?::uuid, ?, 'Admin', 'x', 'x', true)", id, email);
    }

    @Test
    void theLastActiveAdminCannotBeDisabled() throws Exception {
        insertAdmin(ADMIN_B, "b@ops.test");
        // with a second admin around, disabling it is fine
        assertEquals(200, h.post(admin, "/api/admin/users/" + ADMIN_B + "/disable", "").status());
        // now only ops is left: a different admin (a fresh one, then ops marked gone) cannot take it down
        insertAdmin("00000000-0000-4000-8000-0000000009b2", "c@ops.test");
        h.update("update app_user set disabled = true where id = ?::uuid", OPS);
        PlatformAdmin platform = new PlatformAdmin(h.ds, clock, new VenueAdmin(h.ds, clock, Escalation.disabled()),
                new Stations(h.ds, clock));
        Reply r = platform.disableUser(java.util.UUID.fromString(OPS), java.util.UUID.fromString("00000000-0000-4000-8000-0000000009b2"));
        assertEquals(409, r.status());
        assertEquals("last_admin", ((Views.ErrorBody) r.body()).error());
        assertEquals(1, h.count("select count(*) from app_user where is_admin and not disabled"));
        assertEquals(1, h.count("select count(*) from audit_log where action = 'admin.user_disable'"), "only the first disable");
    }

    @Test
    void twoAdminsDisablingEachOtherAtOnceLeaveOne() throws Exception {
        insertAdmin(ADMIN_B, "b@ops.test");
        String b = h.auth.issueSession(java.util.UUID.fromString(ADMIN_B), "user", null, true, Duration.ofHours(1));
        for (int round = 0; round < 1; round++) {
            var aDisablesB = java.util.concurrent.CompletableFuture.supplyAsync(() -> status(admin, "/api/admin/users/" + ADMIN_B + "/disable"));
            var bDisablesA = java.util.concurrent.CompletableFuture.supplyAsync(() -> status(b, "/api/admin/users/" + OPS + "/disable"));
            List<Integer> statuses = List.of(aDisablesB.get(10, java.util.concurrent.TimeUnit.SECONDS),
                    bDisablesA.get(10, java.util.concurrent.TimeUnit.SECONDS));
            assertEquals(1, statuses.stream().filter(s -> s == 200).count(), String.valueOf(statuses));
            assertTrue(statuses.stream().anyMatch(s -> s == 409 || s == 401), "the loser is refused: " + statuses);
        }
        assertEquals(1, h.count("select count(*) from app_user where is_admin and not disabled"), "someone can still sign in as admin");
    }

    int status(String token, String path) {
        try {
            return h.post(token, path, "").status();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void disablingAUserClosesTheirOpenWebSocket() throws Exception {
        String owner = h.owner();
        try (WsClient ws = WsClient.authed(h.base, VENUE, owner)) {
            assertEquals(200, h.post(admin, "/api/admin/users/" + DRITA + "/disable", "").status());
            assertEquals("revoked", ws.await(WsClient.type("auth.ended")).get("reason").asText());
            ws.awaitClosed();
        }
    }
}
