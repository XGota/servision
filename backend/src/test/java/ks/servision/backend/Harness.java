package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.zaxxer.hikari.HikariDataSource;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;

/**
 * Test fixture for the slice-2 ITs: resets servision_test (never any other database) and starts a
 * server of its own with the given settings, so rate limiter and timers never leak between tests.
 */
final class Harness implements AutoCloseable {
    static final String VENUE = "00000000-0000-4000-8000-000000000001";
    static final String ARTA = "00000000-0000-4000-8000-000000000101";
    static final String BLERIM = "00000000-0000-4000-8000-000000000102";
    static final String DRITA = "00000000-0000-4000-8000-000000000103";
    static final String OPS = "00000000-0000-4000-8000-000000000901";
    static final String DRITA_EMAIL = "drita@kafeliria.test";
    static final String DRITA_PASSWORD = "liria-owner-dev";
    static final String OPS_EMAIL = "ops@servision.test";
    static final String OPS_PASSWORD = "ops-admin-dev";
    static final String STAFF_CODE = "LIRIA";
    static final String TASK_CALL_T3 = "00000000-0000-4000-8000-000000000501";
    static final String TASK_BILL_T5 = "00000000-0000-4000-8000-000000000502";
    static final String TASK_CONFIRM_T2 = "00000000-0000-4000-8000-000000000503";

    final HikariDataSource ds;
    final HttpClient http = HttpClient.newHttpClient();
    Server server;
    String base;
    Auth auth;
    private final Map<String, String> tokens = new HashMap<>();

    private Harness(HikariDataSource ds) {
        this.ds = ds;
    }

    /** Opens the pool and resets the database (Flyway clean, migrate, seed). No server yet. */
    static Harness open() throws Exception {
        Config config = Config.fromEnv(System.getenv(), "servision_test");
        // fixed name: the tests wipe this database, never point them at a real one
        config = new Config(config.httpHost(), 0, config.dbHost(), config.dbPort(), "servision_test",
                config.dbUser(), config.dbPassword(), true);
        Database.ensureDatabaseExists(config);
        Harness h = new Harness(Database.pool(config));
        var flyway = Database.flywayConfig(h.ds, true).cleanDisabled(false).load();
        flyway.clean();
        flyway.migrate();
        return h;
    }

    static Harness start(Settings settings) throws Exception {
        Harness h = open();
        h.startServer(settings);
        return h;
    }

    void startServer(Settings settings) {
        server = Server.start(ds, "127.0.0.1", 0, settings);
        auth = new Auth(ds, settings.auth());
        tokens.clear();
        base = "http://127.0.0.1:" + server.port();
    }

    void stopServer() {
        if (server != null) server.close();
        server = null;
    }

    @Override
    public void close() {
        stopServer();
        ds.close();
    }

    static String tableId(int n) {
        return "00000000-0000-4000-8000-00000000020" + n;
    }

    static String token(int n) {
        return "liria-t" + n;
    }

    record Resp(int status, JsonNode body, HttpResponse<String> raw) {}

    /** No session. */
    Resp get(String path) throws Exception {
        return get(null, path);
    }

    Resp get(String token, String path) throws Exception {
        return send(request(token, path).GET().build());
    }

    /** No session. */
    Resp post(String path, String json) throws Exception {
        return post(null, path, json);
    }

    Resp post(String token, String path, String json) throws Exception {
        return send(request(token, path)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json))
                .build());
    }

    /** A POST with extra headers, given as name, value pairs (no session). */
    Resp postWithHeaders(String path, String json, String... nameValue) throws Exception {
        HttpRequest.Builder b = request(null, path).header("Content-Type", "application/json");
        for (int i = 0; i < nameValue.length; i += 2) b.header(nameValue[i], nameValue[i + 1]);
        return send(b.POST(HttpRequest.BodyPublishers.ofString(json)).build());
    }

    Resp put(String token, String path, String json) throws Exception {
        return send(request(token, path)
                .header("Content-Type", "application/json")
                .PUT(HttpRequest.BodyPublishers.ofString(json))
                .build());
    }

    Resp delete(String token, String path) throws Exception {
        return send(request(token, path).DELETE().build());
    }

    private static HttpRequest.Builder requestBuilder(String url, String token) {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(url));
        if (token != null) b.header("Authorization", "Bearer " + token);
        return b;
    }

    private HttpRequest.Builder request(String token, String path) {
        return requestBuilder(base + path, token);
    }

    private Resp send(HttpRequest req) throws Exception {
        HttpResponse<String> r = http.send(req, HttpResponse.BodyHandlers.ofString());
        return new Resp(r.statusCode(), r.body().isEmpty() ? null : Json.MAPPER.readTree(r.body()), r);
    }

    // ---- sessions (one login per user and harness, cached) ----

    String arta() throws Exception {
        return staffToken("1234");
    }

    String blerim() throws Exception {
        return staffToken("5678");
    }

    String owner() throws Exception {
        return tokens.computeIfAbsent("owner", k -> {
            try {
                return loginToken("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    /** An admin session (password and TOTP) of the seeded ops admin, using the system clock for the code. */
    String admin() throws Exception {
        return admin(Instant.now());
    }

    /** The same for a server running on a fake clock: the code must be the one for that clock's instant. */
    String admin(Instant at) throws Exception {
        return tokens.computeIfAbsent("admin", k -> {
            try {
                return loginToken("/api/auth/admin", adminBody(OPS_EMAIL, OPS_PASSWORD, opsTotp(at)));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    /** The ops admin through the owner endpoint: a user session without the admin flag (no TOTP was asked). */
    String opsWithoutTotp() throws Exception {
        return tokens.computeIfAbsent("ops-user", k -> {
            try {
                return loginToken("/api/auth/owner", ownerBody(OPS_EMAIL, OPS_PASSWORD));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    static final String OTHER_VENUE = "00000000-0000-4000-8000-0000000000a1";
    static final String OTHER_EMAIL = "other@owner.test";
    static final String OTHER_PASSWORD = "other-owner-password";

    /** A second venue (one area, one table) with its own owner; returns that owner's token. */
    String otherOwner() throws Exception {
        update("insert into venue (id, name, staff_code) values (?::uuid, 'Other Bar', 'OTHER')", OTHER_VENUE);
        update("insert into area (id, venue_id, name) values ('00000000-0000-4000-8000-0000000000a2', ?::uuid, 'Main')", OTHER_VENUE);
        update("insert into dining_table (id, venue_id, area_id, label, seats, qr_token) values"
                + " ('00000000-0000-4000-8000-0000000000a3', ?::uuid, '00000000-0000-4000-8000-0000000000a2', 'X1', 2, 'other-x1')",
                OTHER_VENUE);
        update("insert into app_user (id, email, display_name, password_hash) values"
                + " ('00000000-0000-4000-8000-0000000000b1', ?, 'Other', ?)", OTHER_EMAIL, Passwords.hash(OTHER_PASSWORD));
        update("insert into membership (user_id, venue_id, role) values"
                + " ('00000000-0000-4000-8000-0000000000b1', ?::uuid, 'owner')", OTHER_VENUE);
        return loginToken("/api/auth/owner", ownerBody(OTHER_EMAIL, OTHER_PASSWORD));
    }

    /** Has the owner add a manager with this PIN, then signs that manager in with the venue code. */
    String manager(String pin) throws Exception {
        Resp r = post(owner(), "/api/venues/" + VENUE + "/staff",
                Json.MAPPER.createObjectNode().put("displayName", "Besa").put("role", "manager").put("pin", pin).toString());
        if (r.status() != 201) throw new AssertionError("adding a manager answered " + r.status() + " " + r.body());
        return loginToken("/api/auth/staff", staffBody(STAFF_CODE, pin));
    }

    private String staffToken(String pin) throws Exception {
        return tokens.computeIfAbsent("staff:" + pin, k -> {
            try {
                return loginToken("/api/auth/staff", staffBody(STAFF_CODE, pin));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
    }

    private String loginToken(String path, String body) throws Exception {
        Resp r = post(path, body);
        if (r.status() != 200) throw new AssertionError("login " + path + " answered " + r.status());
        return r.body().get("token").asText();
    }

    static String ownerBody(String email, String password) {
        return Json.MAPPER.createObjectNode().put("email", email).put("password", password).toString();
    }

    static String staffBody(String venueCode, String pin) {
        return Json.MAPPER.createObjectNode().put("venueCode", venueCode).put("pin", pin).toString();
    }

    static String adminBody(String email, String password, String totp) {
        return Json.MAPPER.createObjectNode().put("email", email).put("password", password).put("totp", totp).toString();
    }

    /** The current TOTP code of the seeded admin, for the given clock instant. */
    static String opsTotp(java.time.Instant at) {
        return Totp.code(Totp.base32Decode(Totp.DEV_SECRET_BASE32), Totp.step(at));
    }

    String tableState(int n) throws Exception {
        for (JsonNode t : get(owner(), "/api/venues/" + VENUE + "/tables").body()) {
            if (t.get("id").asText().equals(tableId(n))) return t.get("state").asText();
        }
        throw new IllegalArgumentException("no table " + n);
    }

    /** Event types of a table, oldest first. */
    List<String> eventTypes(int table) throws SQLException {
        return strings("select type from table_event where table_id = ?::uuid order by occurred_at, ctid", tableId(table));
    }

    List<String> strings(String sql, Object... params) throws SQLException {
        try (var c = ds.getConnection(); var ps = c.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) ps.setObject(i + 1, params[i]);
            try (var rs = ps.executeQuery()) {
                List<String> out = new ArrayList<>();
                while (rs.next()) out.add(rs.getString(1));
                return out;
            }
        }
    }

    long count(String sql, Object... params) throws SQLException {
        return Long.parseLong(strings(sql, params).get(0));
    }

    void update(String sql, Object... params) throws SQLException {
        try (var c = ds.getConnection(); var ps = c.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) ps.setObject(i + 1, params[i]);
            ps.executeUpdate();
        }
    }

    static void await(String what, long timeoutMs, BooleanSupplier condition) throws InterruptedException {
        long deadline = System.nanoTime() + timeoutMs * 1_000_000;
        while (!condition.getAsBoolean()) {
            if (System.nanoTime() > deadline) throw new AssertionError("timed out waiting for " + what);
            Thread.sleep(10);
        }
    }

    /** A clock the test moves by hand. */
    static final class TestClock extends Clock {
        private volatile Instant now = Instant.parse("2026-10-31T12:00:00Z");

        void advance(java.time.Duration d) {
            now = now.plus(d);
        }

        @Override
        public java.time.ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
