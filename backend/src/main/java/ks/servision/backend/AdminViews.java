package ks.servision.backend;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** JSON shapes of the admin APIs (camelCase through Jackson). */
public final class AdminViews {
    private AdminViews() {}

    // ---- creating a venue ----

    public record NewVenue(UUID id, String name, String timezone, String staffCode) {}

    /** {@code temporaryPassword} is shown here once and is null when the e-mail already belonged to a user. */
    public record NewOwner(UUID userId, String displayName, String email, boolean existingUser, String temporaryPassword) {}

    public record NewTable(UUID id, String name, String area, int seats, String qrToken) {}

    public record VenueCreated(NewVenue venue, NewOwner owner, List<NewTable> tables) {}

    // ---- listing ----

    public record OwnerRef(UUID userId, String displayName, String email) {}

    public record StationCounts(int online, int stale, int revoked) {}

    public record VenueRow(
            UUID id, String name, String timezone, String lifecycle, String staffCode, List<OwnerRef> owners,
            StationCounts stations, Instant lastActivity, int openIncidents, Instant createdAt) {}

    public record MemberRow(UUID userId, String displayName, String email, String role, boolean disabled) {}

    public record VenueDetail(
            UUID id, String name, String timezone, String lifecycle, String staffCode, List<String> languages,
            Instant createdAt, int tables, int menuItems, List<MemberRow> members, StationCounts stationCounts,
            List<ManageViews.Station> stations, Instant lastActivity, List<Incident> incidents) {}

    // ---- incidents ----

    /** {@code kind}: task_escalated, table_stuck or station_offline; {@code details} depends on the kind. */
    public record Incident(UUID venueId, String venueName, String kind, Instant since, Map<String, Object> details) {}

    // ---- menu import ----

    /** {@code column} is the CSV column name, or null when the whole row (or file) is at fault. */
    public record ImportError(int line, String column, String message) {}

    /** A row left out because the venue's menu already has that item (same category and name_sq, ignoring case). */
    public record SkippedRow(int line, String category, String nameSq) {}

    public record ImportResult(
            boolean ok, boolean dryRun, boolean applied, int rows, int categoriesToCreate, int itemsToCreate,
            List<SkippedRow> skipped, List<ImportError> errors, boolean errorsTruncated) {}

    public record DisabledUser(UUID userId, int sessionsRevoked) {}

    /** {@code wasDisabled} is false when the user was not disabled and nothing changed. */
    public record EnabledUser(UUID userId, boolean wasDisabled) {}

    /** {@code temporaryPassword} is shown here once; the owner's sessions are revoked and they sign in with it. */
    public record PasswordReset(UUID userId, String email, String temporaryPassword, int sessionsRevoked) {}
}
