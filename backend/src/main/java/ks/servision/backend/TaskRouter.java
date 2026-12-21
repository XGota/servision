package ks.servision.backend;

import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import ks.servision.backend.AcceptResult.Accepted;
import ks.servision.backend.AcceptResult.AlreadyTaken;
import ks.servision.backend.AcceptResult.Failed;
import ks.servision.backend.AcceptResult.TaskNotFound;
import ks.servision.backend.AcceptResult.UnknownStaff;
import ks.servision.backend.Operations.Changes;
import ks.servision.backend.Operations.Outcome;
import ks.servision.backend.Operations.TaskRemoval;
import ks.servision.backend.Results.DoneResult;
import ks.servision.backend.Results.GuestResult;
import ks.servision.backend.Results.OverrideResult;
import ks.servision.backend.Views.LineRequest;
import ks.servision.backend.Views.TableRef;
import ks.servision.backend.Views.TaskView;
import org.apache.pekko.actor.typed.ActorRef;
import org.apache.pekko.actor.typed.Behavior;
import org.apache.pekko.actor.typed.javadsl.ActorContext;
import org.apache.pekko.actor.typed.javadsl.Behaviors;
import org.apache.pekko.actor.typed.javadsl.TimerScheduler;

/**
 * One per venue. Every write for the venue (accepts, done, guest actions, overrides, escalation
 * steps) is handled here one message at a time, so competing requests are decided in mailbox
 * order. It does blocking JDBC inline, so it must be spawned on the blocking dispatcher (see
 * VenueRegistry). The conditional UPDATEs and row locks in Repository and Operations keep this
 * correct even if the actor were ever bypassed.
 *
 * <p>Escalation: one timer per unfinished task, keyed by task id. The due time is derived from the
 * stored created_at and escalation_level (see {@link Escalation#nextDue}), and on start the router
 * re-derives the timers of all unfinished tasks from the database, so a restart loses nothing.
 * After each committed change it tells the venue's publisher what to send to WebSocket clients.
 */
public final class TaskRouter {
    private TaskRouter() {}

    public sealed interface Command {}

    public record Accept(UUID taskId, UUID staffId, ActorRef<AcceptResult> replyTo) implements Command {}

    public record Done(UUID taskId, UUID staffId, ActorRef<DoneResult> replyTo) implements Command {}

    /** {@code idem} is null when the request carried no Idempotency-Key. */
    public record GuestOrder(
            TableRef table, java.util.List<LineRequest> lines, Operations.Idempotency idem, ActorRef<GuestResult> replyTo)
            implements Command {}

    public record GuestCall(TableRef table, Operations.Idempotency idem, ActorRef<GuestResult> replyTo)
            implements Command {}

    public record GuestBill(TableRef table, Operations.Idempotency idem, ActorRef<GuestResult> replyTo)
            implements Command {}

    public record OverrideTable(UUID tableId, String state, UUID staffId, ActorRef<OverrideResult> replyTo)
            implements Command {}

    /** Venue settings; when thresholds change they apply to the timers of the open tasks at once. */
    public record UpdateSettings(UUID actor, Body body, ActorRef<Reply> replyTo) implements Command {}

    /** A new QR token for one table. Runs here so it is ordered with the venue's guest actions. */
    public record RotateQr(UUID tableId, UUID actor, ActorRef<Reply> replyTo) implements Command {}

    /**
     * Tasks that went from accepted back to open outside the router (a member was disabled): publish them and arm
     * their timers. Their current state is read again, as a waiter may have accepted one since the commit.
     */
    public record Reopened(java.util.List<UUID> taskIds) implements Command {}

    /** Timer fired: escalate the task if it is still at {@code level}. */
    private record Escalate(UUID taskId, int level) implements Command {}

    /** Sent once at start: schedule the timers of tasks that were already open. */
    private record Recover() implements Command {}

    public static Behavior<Command> create(
            UUID venueId,
            Repository repo,
            Operations ops,
            VenueAdmin admin,
            Escalation escalation,
            PushNotifier push,
            ActorRef<VenuePublisher.Command> publisher) {
        return Behaviors.setup(ctx -> Behaviors.withTimers(timers -> {
            Handler h = new Handler(ctx, timers, venueId, repo, ops, admin, new AtomicReference<>(escalation), push, publisher);
            ctx.getSelf().tell(new Recover());
            return Behaviors.receiveMessage(msg -> {
                h.handle(msg);
                return Behaviors.same();
            });
        }));
    }

    private record Handler(
            ActorContext<Command> ctx,
            TimerScheduler<Command> timers,
            UUID venueId,
            Repository repo,
            Operations ops,
            VenueAdmin admin,
            AtomicReference<Escalation> escalation,
            PushNotifier push,
            ActorRef<VenuePublisher.Command> publisher) {

        void handle(Command msg) {
            switch (msg) {
                case Accept a -> a.replyTo().tell(accept(a));
                case Done d -> d.replyTo().tell(run("done of task " + d.taskId(),
                        () -> ops.done(venueId, d.taskId(), d.staffId()), DoneResult.Failed::new));
                case GuestOrder o -> o.replyTo().tell(run("guest order at " + o.table().name(),
                        () -> ops.guestOrder(o.table(), o.lines(), o.idem()), GuestResult.Failed::new));
                case GuestCall c -> c.replyTo().tell(run("guest call at " + c.table().name(),
                        () -> ops.guestCall(c.table(), c.idem()), GuestResult.Failed::new));
                case GuestBill b -> b.replyTo().tell(run("guest bill at " + b.table().name(),
                        () -> ops.guestBill(b.table(), b.idem()), GuestResult.Failed::new));
                case OverrideTable o -> o.replyTo().tell(run("override of table " + o.tableId(),
                        () -> ops.override(venueId, o.tableId(), o.state(), o.staffId()), OverrideResult.Failed::new));
                case UpdateSettings u -> u.replyTo().tell(updateSettings(u));
                case RotateQr q -> q.replyTo().tell(manage("QR rotation of table " + q.tableId(),
                        () -> admin.rotateQr(venueId, q.tableId(), q.actor())));
                case Reopened r -> reopened(r);
                case Escalate e -> escalate(e);
                case Recover r -> recover();
            }
        }

        @FunctionalInterface
        interface Work<R> {
            Outcome<R> run() throws Exception;
        }

        /** Runs a write, publishes its changes after the commit, and turns an exception into a Failed reply. */
        <R> R run(String what, Work<R> work, java.util.function.Function<String, R> failed) {
            try {
                Outcome<R> outcome = work.run();
                publish(outcome.changes());
                return outcome.result();
            } catch (Exception e) {
                ctx.getLog().error("{} failed", what, e);
                return failed.apply(e.getClass().getSimpleName());
            }
        }

        @FunctionalInterface
        interface Management {
            Reply run() throws Exception;
        }

        Reply manage(String what, Management work) {
            try {
                return work.run();
            } catch (Exception e) {
                ctx.getLog().error("{} failed", what, e);
                return Reply.error(500, "internal_error");
            }
        }

        Reply updateSettings(UpdateSettings u) {
            return manage("settings update", () -> {
                Reply r = admin.updateSettings(venueId, u.actor(), u.body());
                // new thresholds: re-derive every timer from created_at and the new thresholds
                if (r.isOk() && u.body().has("escalationMs")) recover();
                if (r.isOk()) publisher.tell(new VenuePublisher.Publish(VenuePublisher.changed("config.changed")));
                return r;
            });
        }

        void publish(Changes changes) {
            for (TaskView t : changes.upserted()) {
                publisher.tell(new VenuePublisher.Publish(VenuePublisher.taskUpserted(t)));
                schedule(t);
                push.taskCreated(t);
            }
            for (TaskRemoval r : changes.removed()) {
                timers.cancel(r.id());
                publisher.tell(new VenuePublisher.Publish(VenuePublisher.taskRemoved(r.id(), r.reason())));
            }
            changes.tables().forEach(t -> publisher.tell(new VenuePublisher.Publish(VenuePublisher.tableUpdated(t))));
        }

        AcceptResult accept(Accept a) {
            try {
                Optional<TaskView> task = repo.findTask(a.taskId());
                if (task.isEmpty() || !task.get().venueId().equals(venueId)) return new TaskNotFound();
                Repository.AcceptAttempt attempt = repo.acceptIfMember(venueId, a.taskId(), a.staffId());
                if (!attempt.member()) return new UnknownStaff();
                Optional<TaskView> accepted = attempt.task();
                if (accepted.isPresent()) {
                    publish(new Changes(java.util.List.of(), java.util.List.of(new TaskRemoval(a.taskId(), "accepted")),
                            java.util.List.of()));
                    return new Accepted(accepted.get());
                }
                // lost the race (or it was already taken): report who holds it
                return repo.findTask(a.taskId())
                        .<AcceptResult>map(t -> new AlreadyTaken(t.acceptedBy()))
                        .orElseGet(TaskNotFound::new);
            } catch (Exception e) {
                ctx.getLog().error("accept of task {} failed", a.taskId(), e);
                return new Failed(e.getClass().getSimpleName());
            }
        }

        void reopened(Reopened r) {
            try {
                java.util.List<TaskView> open = new java.util.ArrayList<>();
                for (UUID id : r.taskIds()) {
                    repo.findTask(id).filter(t -> t.status().equals("open")).ifPresent(open::add);
                }
                publish(new Changes(open, java.util.List.of(), java.util.List.of()));
            } catch (Exception e) {
                ctx.getLog().error("publishing reopened tasks failed", e);
            }
        }

        // ---- escalation ----

        void schedule(TaskView t) {
            Escalation current = escalation.get();
            if (!current.enabled() || t.escalationLevel() >= Escalation.MAX_LEVEL) return;
            if (!t.status().equals("open") && !t.status().equals("escalated")) return;
            // a reopened task escalates from its reopening, not from its creation
            Instant start = t.reopenedAt() != null ? t.reopenedAt() : t.createdAt();
            Instant due = current.nextDue(start, t.priority(), t.escalationLevel());
            Duration delay = Duration.between(Instant.now(), due);
            if (delay.isNegative()) delay = Duration.ZERO;
            // same key replaces an earlier timer, so recovery and creation can both schedule
            timers.startSingleTimer(t.id(), new Escalate(t.id(), t.escalationLevel()), delay);
        }

        void escalate(Escalate e) {
            try {
                Optional<TaskView> escalated = repo.escalate(e.taskId(), e.level());
                if (escalated.isEmpty()) return; // accepted, finished or already at a different level
                publisher.tell(new VenuePublisher.Publish(VenuePublisher.taskUpserted(escalated.get())));
                schedule(escalated.get());
                push.taskEscalated(escalated.get());
            } catch (Exception ex) {
                ctx.getLog().error("escalation of task {} failed", e.taskId(), ex);
            }
        }

        void recover() {
            try {
                Escalation effective = admin.effectiveEscalation(venueId);
                if (effective != null) escalation.set(effective);
                if (!escalation.get().enabled()) return;
                for (TaskView t : repo.escalatable(venueId)) schedule(t);
            } catch (Exception ex) {
                ctx.getLog().error("recovering escalation timers of venue {} failed", venueId, ex);
            }
        }
    }
}
