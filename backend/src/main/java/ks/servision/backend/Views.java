package ks.servision.backend;

import com.fasterxml.jackson.annotation.JsonIgnore;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** JSON shapes returned by the API (camelCase through Jackson). */
public final class Views {
    private Views() {}

    public record TableView(UUID id, String name, UUID areaId, String area, int seats, String state, Instant since) {}

    public record TaskView(
            UUID id,
            UUID venueId,
            UUID tableId,
            String tableName,
            String type,
            String priority,
            String status,
            int escalationLevel,
            Instant createdAt,
            UUID acceptedBy,
            Instant acceptedAt,
            Instant doneAt,
            UUID doneBy,
            /** When an accepted task went back to open (null if never): escalation counts from here. Not sent to clients. */
            @JsonIgnore Instant reopenedAt) {}

    /** A task as the guest sees it: enough to know their request exists, none of the staff behind it. */
    public record GuestTask(UUID id, String type, String status) {
        static GuestTask of(TaskView t) {
            return new GuestTask(t.id(), t.type(), t.status());
        }
    }

    public record ErrorBody(String error) {}

    public record AlreadyAcceptedBody(String error, UUID acceptedBy) {}

    /** 409 on done: {@code error} is not_accepted or accepted_by_other. */
    public record ConflictBody(String error, String status, UUID acceptedBy) {}

    public record OverrideRequest(String state) {}

    public record OrderRequest(List<LineRequest> lines) {}

    public record LineRequest(UUID menuItemId, int quantity) {}

    /** A table as the guest API sees it, found through its QR token. */
    public record TableRef(UUID id, UUID venueId, String name) {}

    public record GuestVenue(UUID id, String name, String currency) {}

    public record GuestTable(UUID id, String name) {}

    public record MenuItemView(UUID id, String name, long priceE4, String vatLetter) {}

    public record MenuCategoryView(UUID id, String name, List<MenuItemView> items) {}

    public record GuestView(GuestVenue venue, GuestTable table, List<MenuCategoryView> menu) {}

    public record OrderBody(UUID orderId, UUID tabId, long totalE4, GuestTask task, String tableState) {}

    public record ActionBody(GuestTask task, String tableState) {}

    public record HealthBody(String status) {}

    // ---- identity ----

    public record OwnerLoginRequest(String email, String password) {}

    public record StaffLoginRequest(String venueCode, String pin) {}

    public record AdminLoginRequest(String email, String password, String totp) {}

    public record UserView(UUID id, String displayName, String email, boolean isAdmin) {}

    /** {@code admin} is true only when this session passed the TOTP check; {@code venueId} is set for staff and station sessions. */
    public record SessionView(String kind, boolean admin, UUID venueId, Instant expiresAt) {}

    public record MembershipView(UUID venueId, String venueName, String role) {}

    /** A group of tables assigned to the user. */
    public record SectionView(UUID id, UUID venueId, String name, List<UUID> tableIds) {}

    /**
     * The paired station behind a station session, with its venue's name. Information only: it grants no membership
     * or role (see {@link Principal#canRead}).
     */
    public record StationView(UUID id, String name, UUID venueId, String venueName) {}

    /** {@code user} is null for station sessions; {@code station} is null for every other kind of session. */
    public record MeBody(
            SessionView session, UserView user, List<MembershipView> memberships, List<SectionView> sections,
            StationView station) {}

    public record LoginBody(
            String token, SessionView session, UserView user, List<MembershipView> memberships,
            List<SectionView> sections) {}

    public record LockedBody(String error, long retryAfter) {}

    /** The answer to a password change: how many of the user's other sessions it ended. */
    public record PasswordChanged(int sessionsRevoked) {}
}
