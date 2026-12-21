package ks.servision.backend;

import java.util.UUID;
import ks.servision.backend.Views.TableView;
import ks.servision.backend.Views.TaskView;

/** Outcomes of router operations, as seen by the HTTP layer (accepts use {@link AcceptResult}). */
public final class Results {
    private Results() {}

    public sealed interface DoneResult {
        record Done(TaskView task) implements DoneResult {}

        record TaskNotFound() implements DoneResult {}

        record UnknownStaff() implements DoneResult {}

        /** Not in accepted status ({@code not_accepted}) or accepted by someone else ({@code accepted_by_other}). */
        record Conflict(String error, String status, UUID acceptedBy) implements DoneResult {}

        record Failed(String reason) implements DoneResult {}
    }

    public sealed interface GuestResult {
        /** {@code body} is an OrderBody or ActionBody. */
        record Ok(Object body) implements GuestResult {}

        /** {@code error}: table_closed (409), unknown_menu_item (422), table_not_found (404). */
        record Rejected(String error) implements GuestResult {}

        record Failed(String reason) implements GuestResult {}
    }

    public sealed interface OverrideResult {
        record Ok(TableView table) implements OverrideResult {}

        record TableNotFound() implements OverrideResult {}

        record UnknownStaff() implements OverrideResult {}

        record Failed(String reason) implements OverrideResult {}
    }
}
