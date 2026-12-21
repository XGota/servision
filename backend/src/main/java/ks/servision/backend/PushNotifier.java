package ks.servision.backend;

import java.sql.SQLException;
import java.util.List;
import java.util.Map;
import ks.servision.backend.ExpoPushSender.Message;
import ks.servision.backend.Views.TaskView;

/**
 * Turns a new high-priority task, or the escalation of any task, into pushes for the waiters who look after the
 * table (see {@link PushTokens#recipients}). Called by the venue's TaskRouter after the change is committed; a failure
 * here is logged and never affects the task.
 */
public final class PushNotifier {
    private final PushTokens tokens;
    private final ExpoPushSender sender;

    public PushNotifier(PushTokens tokens, ExpoPushSender sender) {
        this.tokens = tokens;
        this.sender = sender;
    }

    /** A freshly created task: only high priority ones are pushed. */
    public void taskCreated(TaskView task) {
        if (task.priority().equals("high")) notify(task, "task.created", "New " + label(task.type()));
    }

    public void taskEscalated(TaskView task) {
        notify(task, "task.escalated", "Escalated: " + label(task.type()) + " (level " + task.escalationLevel() + ")");
    }

    private void notify(TaskView task, String kind, String title) {
        try {
            List<String> to = tokens.recipients(task.venueId(), task.tableId());
            if (to.isEmpty()) return;
            Map<String, Object> data = Map.of("kind", kind, "taskId", task.id().toString(), "venueId", task.venueId().toString(),
                    "tableId", task.tableId().toString(), "type", task.type(), "escalationLevel", task.escalationLevel());
            sender.send(to.stream().map(t -> new Message(t, title, task.tableName(), data)).toList());
        } catch (SQLException | RuntimeException e) {
            System.err.println("push for task " + task.id() + " failed: " + e);
        }
    }

    private static String label(String type) {
        return switch (type) {
            case "call" -> "call";
            case "bring_bill" -> "bill request";
            case "confirm_order" -> "order";
            case "greet" -> "guests to greet";
            default -> type.replace('_', ' ');
        };
    }
}
