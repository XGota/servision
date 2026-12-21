package ks.servision.backend;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import ks.servision.backend.Views.MembershipView;
import ks.servision.backend.Views.MeBody;
import ks.servision.backend.Views.SectionView;
import ks.servision.backend.Views.SessionView;
import ks.servision.backend.Views.StationView;
import ks.servision.backend.Views.UserView;

/**
 * Who a valid session belongs to. {@code memberships} already respects the session: a staff session
 * only holds its own venue; {@code sections} are the groups of tables assigned to the user at those venues. A station session has no user and no memberships, only {@code venueId}
 * and {@code station} (its name and its venue's name, shown by {@code /api/me}).
 */
public record Principal(
        UUID sessionId,
        String kind,
        UUID userId,
        UUID venueId,
        boolean admin,
        String displayName,
        String email,
        boolean userIsAdmin,
        Instant expiresAt,
        List<MembershipView> memberships,
        List<SectionView> sections,
        StationView station) {

    public Optional<String> role(UUID venue) {
        return memberships.stream().filter(m -> m.venueId().equals(venue)).map(MembershipView::role).findFirst();
    }

    public boolean isStation() {
        return kind.equals("station");
    }

    /** May this session read the venue's table list and task list? Members, and a station for its own venue only. */
    public boolean canRead(UUID venue) {
        return role(venue).isPresent() || (isStation() && venue.equals(venueId));
    }

    /** Owners and managers may override tables; waiters may not. */
    public boolean canManage(UUID venue) {
        return role(venue).map(r -> r.equals("owner") || r.equals("manager")).orElse(false);
    }

    /** May this session receive the venue's WebSocket events? */
    public boolean canSubscribe(UUID venue) {
        return role(venue).isPresent() || (isStation() && venue.equals(venueId));
    }

    public MeBody me() {
        return new MeBody(
                new SessionView(kind, admin, venueId, expiresAt),
                userId == null ? null : new UserView(userId, displayName, email, userIsAdmin),
                memberships,
                sections,
                station);
    }
}
