package ks.servision.backend;

import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** SERVISION_CORS_ORIGINS: exact-origin allow-list on /api, preflight answered, no headers for anyone else. */
class CorsIT {
    static final String ALLOWED = "http://localhost:5173";
    static final String OTHER = "http://evil.example";

    HttpResponse<String> send(Harness h, String method, String path, String origin, String body) throws Exception {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(h.base + path));
        if (origin != null) b.header("Origin", origin);
        if (body != null) b.header("Content-Type", "application/json");
        b.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
        return h.http.send(b.build(), HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void allowedOriginGetsHeadersOnReadsAndWrites() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation().withCorsOrigins(Set.of(ALLOWED)))) {
            var get = send(h, "GET", "/api/guest/" + token(4), ALLOWED, null);
            assertEquals(200, get.statusCode());
            assertEquals(ALLOWED, get.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());
            assertEquals("Retry-After", get.headers().firstValue("Access-Control-Expose-Headers").orElseThrow());
            assertEquals("Origin", get.headers().firstValue("Vary").orElseThrow());

            var call = send(h, "POST", "/api/guest/" + token(4) + "/call", ALLOWED, "");
            assertEquals(201, call.statusCode());
            assertEquals(ALLOWED, call.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());

            var missing = send(h, "GET", "/api/guest/nope", ALLOWED, null);
            assertEquals(404, missing.statusCode());
            assertEquals(ALLOWED, missing.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());
        }
    }

    @Test
    void rateLimitResponseIsReadableByTheAllowedOrigin() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation().withCorsOrigins(Set.of(ALLOWED)))) {
            HttpResponse<String> last = null;
            for (int i = 0; i < 6; i++) last = send(h, "POST", "/api/guest/" + token(5) + "/call", ALLOWED, "");
            assertEquals(429, last.statusCode());
            assertTrue(last.headers().firstValue("Retry-After").isPresent());
            assertEquals(ALLOWED, last.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());
        }
    }

    @Test
    void preflightFromAllowedOriginIsAnswered() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation().withCorsOrigins(Set.of(ALLOWED)))) {
            var r = send(h, "OPTIONS", "/api/guest/" + token(4) + "/orders", ALLOWED, null);
            assertEquals(204, r.statusCode());
            assertEquals(ALLOWED, r.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());
            assertTrue(r.headers().firstValue("Access-Control-Allow-Methods").orElseThrow().contains("POST"));
            assertTrue(r.headers().firstValue("Access-Control-Allow-Headers").orElseThrow().contains("Content-Type"));
            assertTrue(r.headers().firstValue("Access-Control-Allow-Headers").orElseThrow().contains("Authorization"));
        }
    }

    @Test
    void otherOriginsAndRequestsWithoutOriginGetNoCorsHeaders() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation().withCorsOrigins(Set.of(ALLOWED)))) {
            var get = send(h, "GET", "/api/guest/" + token(4), OTHER, null);
            assertEquals(200, get.statusCode()); // not a server-side block; the browser refuses to expose it
            assertTrue(get.headers().firstValue("Access-Control-Allow-Origin").isEmpty());

            var preflight = send(h, "OPTIONS", "/api/guest/" + token(4) + "/orders", OTHER, null);
            assertTrue(preflight.statusCode() >= 400);
            assertTrue(preflight.headers().firstValue("Access-Control-Allow-Origin").isEmpty());

            // a prefix or different port of an allowed origin is not allowed
            var near = send(h, "GET", "/api/guest/" + token(4), ALLOWED + "0", null);
            assertTrue(near.headers().firstValue("Access-Control-Allow-Origin").isEmpty());

            var none = send(h, "GET", "/api/guest/" + token(4), null, null);
            assertEquals(200, none.statusCode());
            assertTrue(none.headers().firstValue("Access-Control-Allow-Origin").isEmpty());
        }
    }

    @Test
    void emptyListAddsNoCorsHeadersAtAll() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            var get = send(h, "GET", "/api/guest/" + token(4), ALLOWED, null);
            assertEquals(200, get.statusCode());
            assertTrue(get.headers().firstValue("Access-Control-Allow-Origin").isEmpty());
            assertTrue(get.headers().firstValue("Vary").isEmpty());
            var preflight = send(h, "OPTIONS", "/api/guest/" + token(4) + "/orders", ALLOWED, null);
            assertTrue(preflight.statusCode() >= 400);
        }
    }

    @Test
    void parsesTheEnvironmentList() {
        assertEquals(Set.of(), Settings.parseOrigins(null));
        assertEquals(Set.of(), Settings.parseOrigins(" , "));
        assertEquals(Set.of(ALLOWED, "https://a.example"), Settings.parseOrigins(ALLOWED + "/, https://a.example ,"));
    }

    @Test
    void authErrorsAreReadableByTheAllowedOrigin() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation().withCorsOrigins(Set.of(ALLOWED)))) {
            var preflight = send(h, "OPTIONS", "/api/tasks/" + Harness.TASK_CALL_T3 + "/accept", ALLOWED, null);
            assertEquals(204, preflight.statusCode());
            var noSession = send(h, "GET", "/api/me", ALLOWED, null);
            assertEquals(401, noSession.statusCode());
            assertEquals(ALLOWED, noSession.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());
            var badLogin = send(h, "POST", "/api/auth/owner", ALLOWED,
                    Harness.ownerBody(Harness.DRITA_EMAIL, "wrong"));
            assertEquals(401, badLogin.statusCode());
            assertEquals(ALLOWED, badLogin.headers().firstValue("Access-Control-Allow-Origin").orElseThrow());
        }
    }
}
