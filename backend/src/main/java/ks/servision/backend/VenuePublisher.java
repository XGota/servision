package ks.servision.backend;

import java.util.HashSet;
import java.util.Set;
import org.apache.pekko.Done;
import org.apache.pekko.actor.typed.ActorRef;
import org.apache.pekko.actor.typed.Behavior;
import org.apache.pekko.actor.typed.javadsl.Behaviors;
import org.apache.pekko.stream.javadsl.SourceQueueWithComplete;

/**
 * One per venue: the single place WebSocket messages are fanned out from. Each connection owns a
 * bounded queue (drop-oldest, so a stuck client never blocks the venue) that this actor offers
 * every message to, in the order the TaskRouter published them.
 */
public final class VenuePublisher {
    private VenuePublisher() {}

    public sealed interface Command {}

    public record Subscribe(SourceQueueWithComplete<String> queue, ActorRef<Done> replyTo) implements Command {}

    private record Unsubscribe(SourceQueueWithComplete<String> queue) implements Command {}

    /** A ready-to-send JSON text message. */
    public record Publish(String json) implements Command {}

    public static Behavior<Command> create() {
        return Behaviors.setup(ctx -> {
            Set<SourceQueueWithComplete<String>> subscribers = new HashSet<>();
            return Behaviors.receiveMessage(msg -> {
                switch (msg) {
                    case Subscribe s -> {
                        subscribers.add(s.queue());
                        // completes when the connection goes away
                        s.queue().watchCompletion().whenComplete((d, e) -> ctx.getSelf().tell(new Unsubscribe(s.queue())));
                        s.replyTo().tell(Done.getInstance());
                    }
                    case Unsubscribe u -> subscribers.remove(u.queue());
                    case Publish p -> subscribers.forEach(q -> q.offer(p.json()));
                }
                return Behaviors.same();
            });
        });
    }

    public static String taskUpserted(Views.TaskView task) {
        return write(new TaskUpserted("task.upserted", task));
    }

    public static String taskRemoved(java.util.UUID id, String reason) {
        return write(new TaskRemoved("task.removed", id, reason));
    }

    public static String tableUpdated(Views.TableView table) {
        return write(new TableUpdated("table.updated", table));
    }

    /** A venue-wide "reload this" signal: {@code menu.changed} or {@code config.changed}. */
    public static String changed(String type) {
        return write(java.util.Map.of("type", type));
    }

    private record TaskUpserted(String type, Views.TaskView task) {}

    private record TaskRemoved(String type, java.util.UUID id, String reason) {}

    private record TableUpdated(String type, Views.TableView table) {}

    private static String write(Object message) {
        try {
            return Json.MAPPER.writeValueAsString(message);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }
}
