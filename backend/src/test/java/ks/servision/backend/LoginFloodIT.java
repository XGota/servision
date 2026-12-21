package ks.servision.backend;

import static ks.servision.backend.Harness.DRITA_EMAIL;
import static ks.servision.backend.Harness.DRITA_PASSWORD;
import static ks.servision.backend.Harness.ownerBody;
import static ks.servision.backend.Harness.staffBody;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import ks.servision.backend.Harness.Resp;
import ks.servision.backend.Harness.TestClock;
import ks.servision.backend.LoginLimiter.LoginLimits;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Login limits: one client address cannot starve other addresses, and limiting reveals nothing about accounts. */
class LoginFloodIT {
    Harness h;

    TestClock clock;

    @BeforeEach
    void start() throws Exception {
        clock = new TestClock();
        h = Harness.start(Settings.withoutEscalation().withRateLimitClock(clock).withLoginLimits(LoginLimits.DEFAULT));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    CompletableFuture<HttpResponse<String>> async(String path, String json) {
        return h.http.sendAsync(HttpRequest.newBuilder(URI.create(h.base + path))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json)).build(), HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void aFloodFromOneAddressCannotKeepAnotherAddressOrTheOwnerOutOnceItRefills() throws Exception {
        // 400 fake-code logins, at most 64 in flight (more connections at once overflow the listen backlog)
        ExecutorService attackers = Executors.newFixedThreadPool(64);
        List<CompletableFuture<HttpResponse<String>>> flood = IntStream.range(0, 400)
                .mapToObj(i -> CompletableFuture.supplyAsync(() -> async("/api/auth/staff", staffBody("GHOST" + i, "0001")).join(), attackers))
                .toList();
        Map<Integer, Long> statuses = new TreeMap<>(flood.stream().map(CompletableFuture::join)
                .collect(Collectors.groupingBy(HttpResponse::statusCode, Collectors.counting())));
        attackers.shutdown();
        assertEquals(10L, statuses.get(401), "only the address's burst allowance reached the hashing: " + statuses);
        assertEquals(390L, statuses.get(429), "the rest were refused before any work: " + statuses);
        assertEquals(10, h.count("select count(*) from login_attempt where subject like 'venue:GHOST%'"));

        // the flood did not touch the global bucket: another client address is served at once
        assertEquals(LoginLimiter.Verdict.ALLOW, h.server.loginLimiter().check("203.0.113.7").verdict());
        // the flooding address itself gets its owner back after a refill, with nothing queued in front of it
        clock.advance(Duration.ofSeconds(7));
        long t0 = System.nanoTime();
        Resp owner = h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD));
        assertEquals(200, owner.status());
        assertTrue((System.nanoTime() - t0) / 1_000_000 < 3000, "served promptly");
    }

    @Test
    void limitedAnswersAreIdenticalForKnownAndUnknownSubjectsAndDoNoWork() throws Exception {
        for (int i = 0; i < 10; i++) assertEquals(401, h.post("/api/auth/staff", staffBody("NOPE" + i, "0001")).status());
        long attempts = h.count("select count(*) from login_attempt");
        long audits = h.count("select count(*) from audit_log");

        long t0 = System.nanoTime();
        Resp known = h.post("/api/auth/staff", staffBody(Harness.STAFF_CODE, "9999"));
        Resp unknown = h.post("/api/auth/staff", staffBody("GHOST", "9999"));
        Resp knownOwner = h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, "wrong"));
        Resp unknownOwner = h.post("/api/auth/owner", ownerBody("ghost@nowhere.test", "wrong"));
        Resp admin = h.post("/api/auth/admin", Harness.adminBody(Harness.OPS_EMAIL, "wrong", "000000"));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        for (Resp r : List.of(known, unknown, knownOwner, unknownOwner, admin)) {
            assertEquals(429, r.status());
            assertEquals("{\"error\":\"rate_limited\"}", r.body().toString());
            assertTrue(r.raw().headers().firstValue("Retry-After").isPresent());
        }
        assertEquals(attempts, h.count("select count(*) from login_attempt"), "nothing was looked up or recorded");
        assertEquals(audits, h.count("select count(*) from audit_log"));
        assertTrue(ms < 1500, "five refusals took " + ms + " ms: no hashing");
    }

    @Test
    void successfulLoginsDoNotDrainTheGlobalBucket() throws Exception {
        h.stopServer();
        h.startServer(Settings.withoutEscalation().withLoginLimits(LoginLimits.RELAXED));
        for (int i = 0; i < 60; i++) assertEquals(200, h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD)).status(), "login " + i);
    }

    @Test
    void tooManyWrongGuessesAtOnceOverallGet429WithRetryAfter() throws Exception {
        // many addresses are not simulable over loopback, so give the address bucket room and watch the global one,
        // which only wrong guesses (here: made-up e-mails, so no lockout gets involved) charge
        // one at a time on a frozen clock, so every wrong guess is charged before the next is looked at
        h.stopServer();
        h.startServer(Settings.withoutEscalation().withRateLimitClock(clock).withLoginLimits(LoginLimits.RELAXED));
        for (int i = 0; i < 30; i++) {
            assertEquals(401, h.post("/api/auth/owner", ownerBody("ghost" + i + "@nowhere.test", "wrong")).status(), "guess " + i);
        }
        Resp limited = h.post("/api/auth/owner", ownerBody("ghost30@nowhere.test", "wrong"));
        assertEquals(429, limited.status());
        assertTrue(limited.raw().headers().firstValue("Retry-After").isPresent());
        assertEquals("{\"error\":\"rate_limited\"}", limited.body().toString());
        // even a right password waits: the bucket is empty for everyone
        assertEquals(429, h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD)).status());
        clock.advance(Duration.ofSeconds(1));
        assertEquals(200, h.post("/api/auth/owner", ownerBody(DRITA_EMAIL, DRITA_PASSWORD)).status());
    }
}
