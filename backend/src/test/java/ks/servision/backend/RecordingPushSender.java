package ks.servision.backend;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** A fake Expo sender that records what it was asked to send. */
final class RecordingPushSender implements ExpoPushSender {
    private final List<Message> sent = Collections.synchronizedList(new ArrayList<>());

    @Override
    public void send(List<Message> messages) {
        sent.addAll(messages);
    }

    List<Message> messages() {
        synchronized (sent) {
            return new ArrayList<>(sent);
        }
    }

    /** The recipients (tokens) of every message about this task of this kind, in the order sent. */
    List<String> recipients(String taskId, String kind) {
        return messages().stream()
                .filter(m -> taskId.equals(m.data().get("taskId")) && kind.equals(m.data().get("kind")))
                .map(Message::to)
                .toList();
    }

    void clear() {
        sent.clear();
    }
}
