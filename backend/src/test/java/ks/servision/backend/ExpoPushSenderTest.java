package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The real Expo sender against a local stand-in for exp.host: disabled by default, and sends nothing then. */
class ExpoPushSenderTest {
    HttpServer server;
    final List<String> bodies = new CopyOnWriteArrayList<>();
    final List<String> auth = new CopyOnWriteArrayList<>();

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/send", exchange -> {
            bodies.add(new String(exchange.getRequestBody().readAllBytes()));
            auth.add(String.valueOf(exchange.getRequestHeaders().getFirst("Authorization")));
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/send";
    }

    static ExpoPushSender.Message message(String to) {
        return new ExpoPushSender.Message(to, "New call", "T3", Map.of("taskId", "t1"));
    }

    @Test
    void aDisabledSenderMakesNoRequest() throws Exception {
        new HttpExpoPushSender(false, url(), "secret").send(List.of(message("ExponentPushToken[aaaaaaaa]")));
        Thread.sleep(300);
        assertEquals(0, bodies.size());
    }

    @Test
    void theServerSendsNothingUnlessExpoPushIsSwitchedOn() {
        for (Map<String, String> env : List.of(Map.<String, String>of(), Map.of("SERVISION_EXPO_PUSH", "false"),
                Map.of("SERVISION_EXPO_PUSH", "yes"), Map.of("SERVISION_EXPO_PUSH_URL", "http://127.0.0.1:1/x"))) {
            ExpoPushSender sender = Settings.fromEnv(env, true).push();
            assertFalse(((HttpExpoPushSender) sender).enabled(), env.toString());
        }
        assertTrue(((HttpExpoPushSender) Settings.fromEnv(Map.of("SERVISION_EXPO_PUSH", "true"), true).push()).enabled());
        assertEquals(ExpoPushSender.DISABLED, Settings.withoutEscalation().push());
    }

    @Test
    void anEnabledSenderPostsTheMessagesAsAJsonArray() throws Exception {
        new HttpExpoPushSender(true, url(), "tok").send(List.of(message("ExponentPushToken[aaaaaaaa]"), message("ExponentPushToken[bbbbbbbb]")));
        Harness.await("the request", 3000, () -> !bodies.isEmpty());
        JsonNode sent = Json.MAPPER.readTree(bodies.get(0));
        assertEquals(2, sent.size());
        assertEquals("ExponentPushToken[aaaaaaaa]", sent.get(0).get("to").asText());
        assertEquals("New call", sent.get(0).get("title").asText());
        assertEquals("t1", sent.get(0).at("/data/taskId").asText());
        assertEquals("Bearer tok", auth.get(0));
    }
}
