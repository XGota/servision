package ks.servision.backend;

import java.util.List;
import java.util.Map;

/**
 * Sends push notifications through Expo. {@link #send} must not block the caller (the venue's TaskRouter) for long
 * and must not throw: a failed push is logged and dropped, because the task itself is already stored and on the socket.
 */
public interface ExpoPushSender {
    /** One notification for one device token ({@code ExponentPushToken[...]}). */
    record Message(String to, String title, String body, Map<String, Object> data) {}

    void send(List<Message> messages);

    /** Sends nothing. What the server uses unless {@code SERVISION_EXPO_PUSH} is {@code true}. */
    ExpoPushSender DISABLED = messages -> {};
}
