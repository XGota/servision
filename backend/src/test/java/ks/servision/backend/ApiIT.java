package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.zaxxer.hikari.HikariDataSource;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Runs against a real Postgres database, servision_test, created on demand and reset before every test. */
class ApiIT {
    static final String VENUE = "00000000-0000-4000-8000-000000000001";
    static final String ARTA = "00000000-0000-4000-8000-000000000101";
    static final String BLERIM = "00000000-0000-4000-8000-000000000102";
    static final String TASK_CALL_T3 = "00000000-0000-4000-8000-000000000501";
    static final String TASK_BILL_T5 = "00000000-0000-4000-8000-000000000502";
    static final String TASK_CONFIRM_T2 = "00000000-0000-4000-8000-000000000503";

    static HikariDataSource ds;
    static Server server;
    static HttpClient http;
    static String base;

    @BeforeAll
    static void start() throws Exception {
        Config config = Config.fromEnv(System.getenv(), "servision_test");
        // fixed name: the tests wipe this database, never point them at a real one
        config = new Config(config.httpHost(), 0, config.dbHost(), config.dbPort(), "servision_test",
                config.dbUser(), config.dbPassword(), true);
        Database.ensureDatabaseExists(config);
        ds = Database.pool(config);
        resetDatabase();
        server = Server.start(ds, "127.0.0.1", 0, Settings.withoutEscalation());
        base = "http://127.0.0.1:" + server.port();
        http = HttpClient.newHttpClient();
    }

    @AfterAll
    static void stop() {
        if (server != null) server.close();
        if (ds != null) ds.close();
    }

    @BeforeEach
    void reset() {
        resetDatabase();
        TOKENS.clear();
    }

    static void resetDatabase() {
        var flyway = Database.flywayConfig(ds, true).cleanDisabled(false).load();
        flyway.clean();
        flyway.migrate();
    }

    record Resp(int status, JsonNode body) {}

    static Resp get(String path) throws Exception {
        return get(null, path);
    }

    static Resp get(String token, String path) throws Exception {
        return send(builder(token, path).GET().build());
    }

    static Resp post(String token, String path, String json) throws Exception {
        return send(builder(token, path)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json))
                .build());
    }

    static HttpRequest.Builder builder(String token, String path) {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(base + path));
        if (token != null) b.header("Authorization", "Bearer " + token);
        return b;
    }

    /** One login per user and test: the database (and with it every session) is reset before each test. */
    static final java.util.Map<String, String> TOKENS = new java.util.HashMap<>();

    static String token(String key, String path, String body) throws Exception {
        String cached = TOKENS.get(key);
        if (cached != null) return cached;
        Resp r = post(null, path, body);
        assertEquals(200, r.status());
        TOKENS.put(key, r.body().get("token").asText());
        return TOKENS.get(key);
    }

    static String arta() throws Exception {
        return token("arta", "/api/auth/staff", Harness.staffBody("LIRIA", "1234"));
    }

    static String blerim() throws Exception {
        return token("blerim", "/api/auth/staff", Harness.staffBody("LIRIA", "5678"));
    }

    static String owner() throws Exception {
        return token("owner", "/api/auth/owner", Harness.ownerBody("drita@kafeliria.test", "liria-owner-dev"));
    }

    static Resp send(HttpRequest req) throws Exception {
        HttpResponse<String> r = http.send(req, HttpResponse.BodyHandlers.ofString());
        return new Resp(r.statusCode(), r.body().isEmpty() ? null : Json.MAPPER.readTree(r.body()));
    }

    @Test
    void migratesWithAndWithoutSeed() throws Exception {
        // reset() already migrated with the seed; a later start without SERVISION_SEED must still work
        Database.migrate(ds, false);
        Database.migrate(ds, true);
        Database.migrate(ds, false);
        assertEquals(8, get(owner(), "/api/venues/" + VENUE + "/tables").body().size());
    }

    @Test
    void laterVersionedMigrationAppliesToSeededDatabase() throws Exception {
        // a later version shipped after the database was seeded must apply, with or without the seed
        var flyway = Database.flywayConfig(ds, true)
                .locations("classpath:db/migration", "classpath:db/seed", "classpath:db/test-later")
                .load();
        flyway.migrate();
        try (var c = ds.getConnection(); var st = c.createStatement();
                var rs = st.executeQuery("select count(*) from later_migration_probe")) {
            rs.next();
            assertEquals(0, rs.getInt(1));
        }
        // and a start without the seed location still validates
        Database.flywayConfig(ds, false)
                .locations("classpath:db/migration", "classpath:db/test-later")
                .load()
                .migrate();
        assertEquals(8, get(owner(), "/api/venues/" + VENUE + "/tables").body().size());
    }

    @Test
    void appliedVersionedMigrationMissingFromCodeFailsValidation() {
        // V1 to V4 and V99 (probe) applied; then V1 disappears from the code
        Database.flywayConfig(ds, false)
                .locations("classpath:db/migration", "classpath:db/test-later")
                .load()
                .migrate();
        var withoutV1 = Database.flywayConfig(ds, false).locations("classpath:db/test-later").load();
        var e = assertThrows(org.flywaydb.core.api.exception.FlywayValidateException.class, withoutV1::migrate);
        assertTrue(e.getMessage().contains("not resolved locally"), e.getMessage());
    }

    @Test
    void health() throws Exception {
        Resp r = get("/health");
        assertEquals(200, r.status());
        assertEquals("ok", r.body().get("status").asText());
    }

    @Test
    void seededTables() throws Exception {
        Resp r = get(owner(), "/api/venues/" + VENUE + "/tables");
        assertEquals(200, r.status());
        assertEquals(8, r.body().size());
        List<String> names = new ArrayList<>();
        List<String> states = new ArrayList<>();
        for (JsonNode t : r.body()) {
            names.add(t.get("name").asText());
            states.add(t.get("state").asText());
            assertFalse(t.get("area").isNull());
            assertFalse(t.get("area").asText().isBlank());
        }
        assertEquals(List.of("T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"), names);
        assertEquals(List.of("free", "ordered", "attended", "seated", "bill_requested", "away",
                "needs_clearing", "free"), states);
        assertEquals("Salla", r.body().get(0).get("area").asText());
        assertEquals("Terasa", r.body().get(5).get("area").asText());
    }

    @Test
    void unknownVenueIs403BecauseNoMembershipCanExistForIt() throws Exception {
        // 403 rather than 404: the answer does not reveal which venue ids exist
        assertEquals(403, get(owner(), "/api/venues/00000000-0000-4000-8000-0000000000ff/tables").status());
        assertEquals(403, get(owner(), "/api/venues/00000000-0000-4000-8000-0000000000ff/tasks?status=open").status());
    }

    @Test
    void openTasksSortedByPriorityThenNewest() throws Exception {
        Resp r = get(owner(), "/api/venues/" + VENUE + "/tasks?status=open");
        assertEquals(200, r.status());
        assertEquals(3, r.body().size());
        // high 2 min (T3 call), high 5 min (T5 bill), then the newer but medium T2 confirm_order
        assertEquals(List.of("T3", "T5", "T2"),
                List.of(r.body().get(0).get("tableName").asText(), r.body().get(1).get("tableName").asText(),
                        r.body().get(2).get("tableName").asText()));
        JsonNode first = r.body().get(0);
        assertEquals(TASK_CALL_T3, first.get("id").asText());
        assertEquals("call", first.get("type").asText());
        assertEquals("high", first.get("priority").asText());
        assertEquals("open", first.get("status").asText());
        assertFalse(first.get("createdAt").isNull());
        assertTrue(first.get("createdAt").textValue().endsWith("Z"));
        assertTrue(first.get("acceptedBy").isNull());
        assertEquals("bring_bill", r.body().get(1).get("type").asText());
        assertEquals("confirm_order", r.body().get(2).get("type").asText());
    }

    @Test
    void invalidStatusFilterIs400() throws Exception {
        assertEquals(400, get(owner(), "/api/venues/" + VENUE + "/tasks?status=bogus").status());
    }

    @Test
    void acceptThenAcceptAgain() throws Exception {
        Resp first = post(arta(), "/api/tasks/" + TASK_CALL_T3 + "/accept", "");
        assertEquals(200, first.status());
        assertEquals("accepted", first.body().get("status").asText());
        assertEquals(ARTA, first.body().get("acceptedBy").asText());
        assertEquals("T3", first.body().get("tableName").asText());
        assertFalse(first.body().get("acceptedAt").isNull());
        assertTrue(first.body().get("acceptedAt").textValue().endsWith("Z"));

        Resp second = post(blerim(), "/api/tasks/" + TASK_CALL_T3 + "/accept", "");
        assertEquals(409, second.status());
        assertEquals("already_accepted", second.body().get("error").asText());
        assertEquals(ARTA, second.body().get("acceptedBy").asText());

        // the accepted task no longer shows up as open
        Resp open = get(owner(), "/api/venues/" + VENUE + "/tasks?status=open");
        assertEquals(2, open.body().size());
    }

    @Test
    void concurrentAcceptsHaveExactlyOneWinner() throws Exception {
        int attempts = 12;
        CountDownLatch go = new CountDownLatch(1);
        List<CompletableFuture<Resp>> calls = new ArrayList<>();
        for (int i = 0; i < attempts; i++) {
            String staff = i % 2 == 0 ? arta() : blerim();
            calls.add(CompletableFuture.supplyAsync(() -> {
                try {
                    go.await();
                    return post(staff, "/api/tasks/" + TASK_BILL_T5 + "/accept", "");
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }));
        }
        go.countDown();
        int ok = 0;
        int conflict = 0;
        String winner = null;
        List<Resp> losers = new ArrayList<>();
        for (CompletableFuture<Resp> f : calls) {
            Resp r = f.get();
            if (r.status() == 200) {
                ok++;
                winner = r.body().get("acceptedBy").asText();
            } else if (r.status() == 409) {
                conflict++;
                losers.add(r);
            }
        }
        assertEquals(1, ok);
        assertEquals(attempts - 1, conflict);
        for (Resp loser : losers) assertEquals(winner, loser.body().get("acceptedBy").asText());
    }

    @Test
    void unknownTaskIs404() throws Exception {
        Resp r = post(arta(), "/api/tasks/00000000-0000-4000-8000-0000000009ff/accept", "");
        assertEquals(404, r.status());
        assertEquals("task_not_found", r.body().get("error").asText());
    }

    @Test
    void theActingUserIsTheSessionUserAndABodyStaffIdIsIgnored() throws Exception {
        // the body no longer says who accepts: Arta's session wins over a staffId naming Blerim
        Resp r = post(arta(), "/api/tasks/" + TASK_CONFIRM_T2 + "/accept", "{\"staffId\":\"" + BLERIM + "\"}");
        assertEquals(200, r.status());
        assertEquals(ARTA, r.body().get("acceptedBy").asText());
        // any body, or none, is fine
        assertEquals(200, post(arta(), "/api/tasks/" + TASK_CALL_T3 + "/accept", "not json").status());
        Resp open = get(owner(), "/api/venues/" + VENUE + "/tasks?status=open");
        assertEquals(1, open.body().size());
        assertNull(open.body().get(0).get("acceptedAt").textValue());
    }
}
