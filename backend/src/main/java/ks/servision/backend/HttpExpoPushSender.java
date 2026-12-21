package ks.servision.backend;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The real sender: POSTs to the Expo push API (batches of at most 100 messages, asynchronously). Disabled by default:
 * a disabled sender makes no request at all. Configured by {@code SERVISION_EXPO_PUSH} ({@code true} to enable),
 * {@code SERVISION_EXPO_PUSH_URL} and {@code SERVISION_EXPO_PUSH_ACCESS_TOKEN} (optional, for enhanced security).
 */
public final class HttpExpoPushSender implements ExpoPushSender {
    public static final String DEFAULT_URL = "https://exp.host/--/api/v2/push/send";
    static final int BATCH = 100;

    private final boolean enabled;
    private final URI url;
    private final String accessToken;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    public HttpExpoPushSender(boolean enabled, String url, String accessToken) {
        this.enabled = enabled;
        this.url = URI.create(url == null || url.isBlank() ? DEFAULT_URL : url.trim());
        this.accessToken = accessToken == null || accessToken.isBlank() ? null : accessToken.trim();
    }

    /** From {@code SERVISION_EXPO_PUSH*}; without {@code SERVISION_EXPO_PUSH=true} nothing is ever sent. */
    public static ExpoPushSender fromEnv(Map<String, String> env) {
        boolean on = "true".equalsIgnoreCase(env.get("SERVISION_EXPO_PUSH"));
        return new HttpExpoPushSender(on, env.get("SERVISION_EXPO_PUSH_URL"), env.get("SERVISION_EXPO_PUSH_ACCESS_TOKEN"));
    }

    public boolean enabled() {
        return enabled;
    }

    @Override
    public void send(List<Message> messages) {
        if (!enabled || messages.isEmpty()) return;
        for (int from = 0; from < messages.size(); from += BATCH) {
            post(new ArrayList<>(messages.subList(from, Math.min(from + BATCH, messages.size()))));
        }
    }

    private void post(List<Message> batch) {
        try {
            HttpRequest.Builder req = HttpRequest.newBuilder(url)
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(Json.MAPPER.writeValueAsString(batch.stream()
                            .map(m -> Map.of("to", m.to(), "title", m.title(), "body", m.body(), "data", m.data(),
                                    "sound", "default", "priority", "high"))
                            .toList())));
            if (accessToken != null) req.header("Authorization", "Bearer " + accessToken);
            http.sendAsync(req.build(), HttpResponse.BodyHandlers.discarding()).whenComplete((response, error) -> {
                if (error != null) System.err.println("expo push failed: " + error);
                else if (response.statusCode() >= 300) System.err.println("expo push answered " + response.statusCode());
            });
        } catch (Exception e) {
            System.err.println("expo push failed: " + e);
        }
    }
}
