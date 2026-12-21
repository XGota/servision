package ks.servision.backend;

import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Predicate;

/** Minimal WebSocket test client: queues every text message as JSON and counts protocol pings. */
final class WsClient implements AutoCloseable {
    final BlockingQueue<JsonNode> messages = new LinkedBlockingQueue<>();
    final AtomicInteger pings = new AtomicInteger();
    private static final HttpClient SHARED = HttpClient.newHttpClient();
    private WebSocket socket;
    /** Close status and reason once the server has closed the socket (null before). */
    volatile Integer closeCode;
    volatile String closeReason;

    static WsClient connect(String baseHttpUrl, String path) throws Exception {
        WsClient c = new WsClient();
        c.socket = SHARED
                .newWebSocketBuilder()
                .buildAsync(URI.create(baseHttpUrl.replaceFirst("^http", "ws") + path), c.new Listener())
                .get(5, TimeUnit.SECONDS);
        return c;
    }

    /** Connects, sends the first-message auth and waits for the server's {@code auth.ok}. */
    static WsClient authed(String baseHttpUrl, String venueId, String token) throws Exception {
        WsClient c = connect(baseHttpUrl, "/ws/venues/" + venueId);
        c.send("{\"type\":\"auth\",\"token\":\"" + token + "\"}");
        c.await(type("auth.ok"));
        return c;
    }

    void send(String text) throws Exception {
        socket.sendText(text, true).get(5, TimeUnit.SECONDS);
    }

    /** Waits for the server to close the socket. */
    void awaitClosed() throws Exception {
        long deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos();
        while (closeCode == null) {
            if (System.nanoTime() > deadline) throw new AssertionError("socket was not closed by the server");
            Thread.sleep(10);
        }
    }

    /** Waits for the next message matching {@code match}, discarding the ones before it. */
    JsonNode await(Predicate<JsonNode> match) throws Exception {
        return await(match, Duration.ofSeconds(5));
    }

    JsonNode await(Predicate<JsonNode> match, Duration timeout) throws Exception {
        long deadline = System.nanoTime() + timeout.toNanos();
        while (true) {
            long left = deadline - System.nanoTime();
            JsonNode m = left <= 0 ? null : messages.poll(left, TimeUnit.NANOSECONDS);
            if (m == null) throw new AssertionError("no matching WebSocket message within " + timeout);
            if (match.test(m)) return m;
        }
    }

    static Predicate<JsonNode> type(String type) {
        return m -> m.path("type").asText().equals(type);
    }

    @Override
    public void close() {
        if (socket != null) socket.sendClose(WebSocket.NORMAL_CLOSURE, "done");
    }

    private final class Listener implements WebSocket.Listener {
        private final StringBuilder text = new StringBuilder();

        @Override
        public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
            text.append(data);
            if (last) {
                try {
                    messages.add(Json.MAPPER.readTree(text.toString()));
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
                text.setLength(0);
            }
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket ws, int statusCode, String reason) {
            closeReason = reason;
            closeCode = statusCode;
            return null;
        }

        @Override
        public CompletionStage<?> onPing(WebSocket ws, ByteBuffer message) {
            pings.incrementAndGet();
            return WebSocket.Listener.super.onPing(ws, message);
        }
    }
}
