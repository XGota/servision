package ks.servision.backend;

import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.apache.pekko.Done;
import org.apache.pekko.actor.typed.ActorRef;
import org.apache.pekko.actor.typed.Behavior;
import org.apache.pekko.actor.typed.DispatcherSelector;
import org.apache.pekko.actor.typed.javadsl.ActorContext;
import org.apache.pekko.actor.typed.javadsl.Behaviors;
import org.apache.pekko.stream.javadsl.SourceQueueWithComplete;

/**
 * Guardian actor: owns one TaskRouter and one VenuePublisher per venue. Routers of the venues that
 * exist at start are spawned immediately, so their escalation timers are re-derived from the
 * database on every server start; others are spawned on first use.
 */
public final class VenueRegistry {
    private VenueRegistry() {}

    public sealed interface Command {}

    /** Hands a command to the venue's TaskRouter. */
    public record Forward(UUID venueId, TaskRouter.Command command) implements Command {}

    /** Registers a WebSocket connection's queue with the venue's publisher; replies when registered. */
    public record Subscribe(UUID venueId, SourceQueueWithComplete<String> queue, ActorRef<Done> replyTo)
            implements Command {}

    /** Sends a ready-made JSON message to every WebSocket of the venue (for changes made outside the TaskRouter). */
    public record Publish(UUID venueId, String json) implements Command {}

    private record Venue(ActorRef<TaskRouter.Command> router, ActorRef<VenuePublisher.Command> publisher) {}

    public static Behavior<Command> create(
            Repository repo, Operations ops, VenueAdmin admin, Escalation escalation, PushNotifier push,
            Collection<UUID> venueIds) {
        return Behaviors.setup(ctx -> {
            Map<UUID, Venue> venues = new HashMap<>();
            venueIds.forEach(id -> venue(ctx, venues, id, repo, ops, admin, escalation, push));
            return Behaviors.receiveMessage(msg -> {
                switch (msg) {
                    case Forward f -> venue(ctx, venues, f.venueId(), repo, ops, admin, escalation, push).router().tell(f.command());
                    case Subscribe s -> venue(ctx, venues, s.venueId(), repo, ops, admin, escalation, push)
                            .publisher()
                            .tell(new VenuePublisher.Subscribe(s.queue(), s.replyTo()));
                    case Publish p -> venue(ctx, venues, p.venueId(), repo, ops, admin, escalation, push)
                            .publisher()
                            .tell(new VenuePublisher.Publish(p.json()));
                }
                return Behaviors.same();
            });
        });
    }

    private static Venue venue(
            ActorContext<Command> ctx,
            Map<UUID, Venue> venues,
            UUID id,
            Repository repo,
            Operations ops,
            VenueAdmin admin,
            Escalation escalation,
            PushNotifier push) {
        return venues.computeIfAbsent(id, key -> {
            ActorRef<VenuePublisher.Command> publisher = ctx.spawn(VenuePublisher.create(), "publisher-" + key);
            ActorRef<TaskRouter.Command> router = ctx.spawn(
                    TaskRouter.create(key, repo, ops, admin, escalation, push, publisher),
                    "task-router-" + key,
                    // blocking JDBC must stay off the default dispatcher
                    DispatcherSelector.blocking());
            return new Venue(router, publisher);
        });
    }
}
