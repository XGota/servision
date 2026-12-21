package ks.servision.backend;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** JSON shapes of the owner APIs (camelCase through Jackson). */
public final class ManageViews {
    private ManageViews() {}

    // ---- menu ----

    public record MenuCategory(UUID id, String nameSq, String nameEn, int sortOrder, List<MenuItem> items) {}

    public record MenuItem(
            UUID id, UUID categoryId, String nameSq, String nameEn, long priceE4, String vatLetter, boolean available,
            int sortOrder) {}

    public record MenuBody(List<MenuCategory> categories) {}

    // ---- staff and sections ----

    public record StaffMember(
            UUID userId, String displayName, String email, String phone, String role, boolean hasPin, boolean disabled,
            Instant createdAt) {}

    public record Section(UUID id, String name, UUID userId, String userName, int sortOrder, List<UUID> tableIds) {}

    // ---- settings ----

    public record EscalationMs(int high, int medium, int low) {}

    public record Settings(
            String name, String timezone, String staffCode, List<String> languages, EscalationMs escalationMs,
            EscalationMs escalationDefaultsMs, int tableAlertMinutes) {}

    public record StaffCodeBody(String staffCode) {}

    // ---- qr ----

    public record Qr(UUID tableId, String tableName, String area, String token) {}

    // ---- today and alerts ----

    public record AcceptTime(long count, Double medianSeconds, Double p90Seconds) {}

    public record Today(
            String date, String timezone, Instant from, Instant to, long orders, long items, long revenueE4,
            long guestCalls, long billRequests, AcceptTime timeToAccept, long escalations, long tablesTurned) {}

    public record StuckTable(UUID tableId, String tableName, String state, Instant since, long minutes) {}

    public record StaleStation(UUID id, String name, Instant lastSeen, long minutes) {}

    /**
     * A table whose free-table QR scans were refused ({@code too_many_visits}) in the last hour, for the current code:
     * someone may have a photo of it. Rotating the code clears the alert.
     */
    public record QrMisuse(UUID tableId, String tableName, long refusals, Instant since, Instant last) {}

    public record Alerts(
            List<Views.TaskView> escalatedTasks, List<StuckTable> tables, List<StaleStation> stations,
            int tableAlertMinutes, int stationStaleMinutes, List<QrMisuse> qrMisuse) {}

    // ---- stations ----

    public record PairingCode(String code, Instant expiresAt) {}

    public record Station(
            UUID id, String name, String publicKeyFingerprint, Instant pairedAt, Instant lastSeen, Instant revokedAt,
            String status) {}

    public record PairedStation(String token, UUID stationId, UUID venueId, String name, String publicKeyFingerprint) {}
}
