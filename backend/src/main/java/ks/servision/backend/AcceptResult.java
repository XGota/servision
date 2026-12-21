package ks.servision.backend;

import java.util.UUID;
import ks.servision.backend.Views.TaskView;

/** Outcome of an accept attempt, as seen by the HTTP layer. */
public sealed interface AcceptResult {
    record Accepted(TaskView task) implements AcceptResult {}

    /** The task exists but is no longer open or escalated. */
    record AlreadyTaken(UUID acceptedBy) implements AcceptResult {}

    record TaskNotFound() implements AcceptResult {}

    record UnknownStaff() implements AcceptResult {}

    record Failed(String reason) implements AcceptResult {}
}
