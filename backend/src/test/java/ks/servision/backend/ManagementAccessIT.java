package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;

/**
 * One table of every owner endpoint with who may call it: waiters and another venue's owner get 403 (a waiter may
 * read the menu and sections), a manager is allowed except where only owners may. The table is checked against
 * {@link Routes#ENDPOINTS}, so a route added there without a row here fails the test.
 */
class ManagementAccessIT {
    static final String UNKNOWN = "00000000-0000-4000-8000-0000000009aa";

    /** {@code members}: any member may call it; {@code ownerOnly}: managers are refused too. */
    record Row(String method, String template, String body, boolean members, boolean ownerOnly) {
        String key() {
            return method + " " + template;
        }

        String path() {
            // real task and table ids, so a refusal is the role check and not a lookup that found nothing
            return template.replace("{venueId}", VENUE)
                    .replace("/api/tasks/{taskId}", "/api/tasks/" + ApiIT.TASK_CALL_T3)
                    .replace("/api/tables/{tableId}", "/api/tables/" + Harness.tableId(7))
                    .replaceAll("\\{[A-Za-z]+\\}", UNKNOWN);
        }
    }

    static Row manage(String method, String template, String body) {
        return new Row(method, template, body, false, false);
    }

    static final List<Row> TABLE = List.of(
            new Row("GET", "/api/venues/{venueId}/menu", "", true, false),
            // members and the venue's stations read the config; bills are for members
            new Row("GET", "/api/venues/{venueId}/config", "", true, false),
            new Row("GET", "/api/venues/{venueId}/bills", "", true, false),
            manage("POST", "/api/venues/{venueId}/menu/categories", "{\"nameSq\":\"X\"}"),
            manage("PUT", "/api/venues/{venueId}/menu/categories/{categoryId}", "{\"nameSq\":\"X\"}"),
            manage("DELETE", "/api/venues/{venueId}/menu/categories/{categoryId}", ""),
            manage("POST", "/api/venues/{venueId}/menu/items", "{}"),
            manage("PUT", "/api/venues/{venueId}/menu/items/{itemId}", "{\"available\":true}"),
            manage("DELETE", "/api/venues/{venueId}/menu/items/{itemId}", ""),
            manage("GET", "/api/venues/{venueId}/staff", ""),
            manage("POST", "/api/venues/{venueId}/staff", "{}"),
            manage("PUT", "/api/venues/{venueId}/staff/{userId}/pin", "{\"pin\":\"2468\"}"),
            manage("POST", "/api/venues/{venueId}/staff/{userId}/disable", ""),
            manage("POST", "/api/venues/{venueId}/staff/{userId}/enable", ""),
            new Row("GET", "/api/venues/{venueId}/sections", "", true, false),
            manage("POST", "/api/venues/{venueId}/sections", "{\"name\":\"Q\"}"),
            manage("PUT", "/api/venues/{venueId}/sections/{sectionId}", "{}"),
            manage("DELETE", "/api/venues/{venueId}/sections/{sectionId}", ""),
            manage("GET", "/api/venues/{venueId}/settings", ""),
            manage("PUT", "/api/venues/{venueId}/settings", "{}"),
            manage("POST", "/api/venues/{venueId}/settings/staff-code/rotate", ""),
            manage("GET", "/api/venues/{venueId}/today", ""),
            manage("GET", "/api/venues/{venueId}/alerts", ""),
            manage("GET", "/api/venues/{venueId}/qr", ""),
            manage("POST", "/api/venues/{venueId}/tables/{tableId}/qr/rotate", ""),
            manage("GET", "/api/venues/{venueId}/stations", ""),
            new Row("POST", "/api/venues/{venueId}/stations/pairing-codes", "", false, true),
            new Row("POST", "/api/venues/{venueId}/stations/{stationId}/revoke", "", false, true));

    /** Every admin route: only an admin session (TOTP) may call it. */
    static final List<Row> ADMIN_TABLE = List.of(
            manage("POST", "/api/admin/venues", "{}"),
            manage("GET", "/api/admin/venues", ""),
            manage("GET", "/api/admin/venues/{venueId}", ""),
            manage("POST", "/api/admin/venues/{venueId}/pairing-codes", ""),
            manage("POST", "/api/admin/venues/{venueId}/menu/import", "category,name_sq,price,vat\n"),
            manage("GET", "/api/admin/incidents", ""),
            manage("POST", "/api/admin/users/{userId}/disable", ""),
            manage("POST", "/api/admin/users/{userId}/enable", ""),
            manage("POST", "/api/admin/users/{userId}/reset-password", ""));

    /** The routes outside the owner APIs, and what a station session gets: only the reads in {@link #STATION_MAY}, and only for its venue. */
    static final List<Row> CORE_TABLE = List.of(
            new Row("POST", "/api/auth/logout", "", true, false),
            new Row("GET", "/api/me", "", true, false),
            new Row("POST", "/api/me/password", "{\"currentPassword\":\"x\",\"newPassword\":\"long-enough-pw\"}", true, false),
            new Row("POST", "/api/me/push-tokens", "{\"token\":\"ExponentPushToken[abcdefgh12]\",\"deviceId\":\"d1\"}", true, false),
            new Row("DELETE", "/api/me/push-tokens/{deviceId}", "", true, false),
            new Row("GET", "/api/venues/{venueId}/tables", "", true, false),
            new Row("GET", "/api/venues/{venueId}/tasks", "", true, false),
            new Row("POST", "/api/tasks/{taskId}/accept", "", true, false),
            new Row("POST", "/api/tasks/{taskId}/done", "", true, false),
            new Row("POST", "/api/tables/{tableId}/state", "{\"state\":\"free\"}", true, false));

    /** Only a station session of the venue may call these (StationSyncIT checks who else is refused). */
    static final List<Row> STATION_ONLY = List.of(new Row("POST", "/api/venues/{venueId}/sync/events", "{\"events\":[]}", false, false));

    /** Station column of the whole route table: 200 for these reads of its own venue, 403 for the rest. */
    static final Set<String> STATION_MAY = Set.of("GET /api/venues/{venueId}/tables", "GET /api/venues/{venueId}/tasks",
            "GET /api/venues/{venueId}/menu", "GET /api/venues/{venueId}/config");

    int call(Harness h, String token, Row r) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(h.base + r.path())).header("Authorization", "Bearer " + token);
        if (!r.body().isEmpty()) b.header("Content-Type", "application/json");
        b.method(r.method(), r.body().isEmpty() ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(r.body()));
        return h.http.send(b.build(), HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    @Test
    void theTableCoversEveryOwnerRoute() {
        Set<String> declared = new TreeSet<>();
        for (Routes.Endpoint e : Routes.ENDPOINTS) {
            if (e.path().startsWith("/api/venues/{venueId}/") && !List.of("tables", "tasks", "sync/events").contains(e.path().substring(22))) {
                declared.add(e.method() + " " + e.path());
            }
        }
        Set<String> covered = new TreeSet<>();
        TABLE.forEach(r -> covered.add(r.key()));
        assertEquals(declared, covered);
    }

    @Test
    void waitersAndOtherVenuesAreRefusedAndManagersAllowedWhereIntended() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String owner = h.owner();
            String arta = h.arta();
            String manager = h.manager("4321");
            String other = h.otherOwner();
            for (Row r : TABLE) {
                String what = r.key();
                int waiter = call(h, arta, r);
                if (r.members()) assertEquals(200, waiter, "waiter " + what); else assertEquals(403, waiter, "waiter " + what);
                assertEquals(403, call(h, other, r), "other venue " + what);
                int m = call(h, manager, r);
                if (r.ownerOnly()) assertEquals(403, m, "manager " + what); else assertTrue(m != 403 && m != 401, "manager " + what + " got " + m);
                int o = call(h, owner, r);
                assertTrue(o != 403 && o != 401, "owner " + what + " got " + o);
            }
        }
    }

    @Test
    void theStationColumnCoversEverySessionRoute() {
        Set<String> declared = new TreeSet<>();
        for (Routes.Endpoint e : Routes.ENDPOINTS) {
            if (e.access() == Routes.Access.SESSION) declared.add(e.method() + " " + e.path());
        }
        Set<String> covered = new TreeSet<>();
        CORE_TABLE.forEach(r -> covered.add(r.key()));
        TABLE.forEach(r -> covered.add(r.key()));
        STATION_ONLY.forEach(r -> covered.add(r.key()));
        ADMIN_TABLE.forEach(r -> covered.add(r.key()));
        assertEquals(declared, covered);
    }

    @Test
    void aStationReadsItsOwnVenueAndIsRefusedEverythingElse() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            h.otherOwner(); // creates the other venue
            String station = h.auth.issueSession(null, "station", java.util.UUID.fromString(VENUE), false,
                    java.time.Duration.ofDays(1));
            List<Row> all = new java.util.ArrayList<>(CORE_TABLE);
            all.addAll(TABLE);
            all.addAll(ADMIN_TABLE);
            for (Row r : all) {
                String what = r.key();
                if (STATION_MAY.contains(what)) {
                    assertEquals(200, call(h, station, r), "station " + what);
                    String elsewhere = r.path().replace(VENUE, Harness.OTHER_VENUE);
                    assertEquals(403, h.get(station, elsewhere).status(), "station, other venue " + what);
                } else if (what.equals("GET /api/me") || what.equals("POST /api/auth/logout")) {
                    continue; // its own session; checked below
                } else {
                    assertEquals(403, call(h, station, r), "station " + what);
                }
            }
            assertEquals(200, h.get(station, "/api/me").status());
            assertEquals(204, h.post(station, "/api/auth/logout", "").status());
            assertEquals(401, h.get(station, "/api/venues/" + VENUE + "/tables").status());
        }
    }

    @Test
    void theAdminTableCoversEveryAdminRoute() {
        Set<String> declared = new TreeSet<>();
        for (Routes.Endpoint e : Routes.ENDPOINTS) {
            if (e.path().startsWith("/api/admin/")) {
                assertEquals(Routes.Access.SESSION, e.access(), e.path());
                declared.add(e.method() + " " + e.path());
            }
        }
        Set<String> covered = new TreeSet<>();
        ADMIN_TABLE.forEach(r -> covered.add(r.key()));
        assertEquals(declared, covered);
    }

    @Test
    void adminRoutesNeedAnAdminSessionNotJustAnAdminUser() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String admin = h.admin();
            String opsWithoutTotp = h.opsWithoutTotp();
            String owner = h.owner();
            String manager = h.manager("4321");
            String arta = h.arta();
            String station = h.auth.issueSession(null, "station", java.util.UUID.fromString(VENUE), false,
                    java.time.Duration.ofDays(1));
            // the same person: is_admin, but this session never passed the TOTP check
            assertTrue(h.get(opsWithoutTotp, "/api/me").body().at("/user/isAdmin").asBoolean());
            assertEquals(false, h.get(opsWithoutTotp, "/api/me").body().at("/session/admin").asBoolean());
            for (Row r : ADMIN_TABLE) {
                String what = r.key();
                assertEquals(401, call(h, "", r), "no session " + what);
                assertEquals(401, call(h, "not-a-token", r), "bad token " + what);
                assertEquals(403, call(h, owner, r), "owner " + what);
                assertEquals(403, call(h, manager, r), "manager " + what);
                assertEquals(403, call(h, arta, r), "waiter " + what);
                assertEquals(403, call(h, station, r), "station " + what);
                assertEquals(403, call(h, opsWithoutTotp, r), "admin user without TOTP " + what);
                int a = call(h, admin, r);
                assertTrue(a != 403 && a != 401, "admin " + what + " got " + a);
            }
            // an unknown path under /api/admin is refused the same way
            assertEquals(403, h.get(owner, "/api/admin/nothing").status());
        }
    }
}
