package ks.servision.backend;

import static org.apache.pekko.http.javadsl.server.PathMatchers.uuidSegment;

import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import org.apache.pekko.http.javadsl.model.StatusCodes;
import org.apache.pekko.http.javadsl.model.headers.RetryAfter;
import org.apache.pekko.http.javadsl.server.AllDirectives;
import org.apache.pekko.http.javadsl.server.Route;
import org.apache.pekko.http.javadsl.unmarshalling.Unmarshaller;
import ks.servision.backend.Views.ErrorBody;

/**
 * The owner APIs under {@code /api/venues/{venueId}} and station pairing. Everything here sits behind the session
 * filter; each route checks the principal's role at the venue: any member may read the menu and sections, owners and
 * managers manage, and a few actions (pairing codes, revoking stations) are for owners only.
 */
final class ManagementRoutes extends AllDirectives {
    /** Everything the management routes need from the rest of the server. */
    record Services(
            MenuAdmin menu, StaffAdmin staff, VenueAdmin venue, Stations stations, RateLimiter pairLimiter,
            PlatformAdmin platform, StationSync sync, Bills bills, PushTokens pushTokens) {}

    private final Routes host;
    private final Services s;

    ManagementRoutes(Routes host, Services services) {
        this.host = host;
        this.s = services;
    }

    PushTokens pushTokens() {
        return s.pushTokens();
    }

    // ---- permission wrappers ----

    private Route member(Principal p, UUID venue, Supplier<Route> next) {
        return p.role(venue).isPresent() ? next.get() : deny();
    }

    /** Any member, or a station of this venue: the data a station reads down (menu, config). */
    private Route reader(Principal p, UUID venue, Supplier<Route> next) {
        return p.canRead(venue) ? next.get() : deny();
    }

    /** Only the station sessions of this venue (not owners, not staff). */
    private Route stationOnly(Principal p, UUID venue, Supplier<Route> next) {
        boolean own = p.isStation() && venue.equals(p.venueId()) && p.station() != null && p.station().id() != null;
        return own ? next.get() : deny();
    }

    /** Owner or manager. */
    private Route manage(Principal p, UUID venue, Supplier<Route> next) {
        return p.canManage(venue) ? next.get() : deny();
    }

    private Route ownerOnly(Principal p, UUID venue, Supplier<Route> next) {
        return "owner".equals(p.role(venue).orElse(null)) ? next.get() : deny();
    }

    /** 403, after reading the body so the connection stays usable. */
    private Route deny() {
        return entity(Unmarshaller.entityToString(), ignored -> host.forbidden());
    }

    /** A JSON object body, as the management classes read it. */
    private Route object(Function<Body, Route> next) {
        return host.jsonBody(com.fasterxml.jackson.databind.JsonNode.class, node ->
                node.isObject() ? next.apply(new Body(node)) : host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body")));
    }

    /** A request without a body that we still read, so the connection stays usable. */
    private Route noBody(Supplier<Route> next) {
        return entity(Unmarshaller.entityToString(), ignored -> next.get());
    }

    private Route done(Routes.SqlSupplier<Reply> work) {
        return onSuccess(host.blocking(work), host::reply);
    }

    /** Slow work (PIN hashing) on the login pool. */
    private Route hashed(Routes.SqlSupplier<Reply> work) {
        return host.pooled(work, host::reply);
    }

    // ---- /api/venues/{venueId}/... ----

    Route venue(Principal p, UUID v) {
        return concat(
                pathPrefix("menu", () -> menu(p, v)),
                pathPrefix("staff", () -> staff(p, v)),
                pathPrefix("sections", () -> sections(p, v)),
                pathPrefix("settings", () -> settings(p, v)),
                path("today", () -> get(() -> manage(p, v, () -> parameterOptional("date", date -> today(v, date))))),
                path("alerts", () -> get(() -> manage(p, v, () -> done(() -> Reply.ok(s.venue().alerts(v)))))),
                path("qr", () -> get(() -> manage(p, v, () -> done(() -> Reply.ok(s.venue().qr(v)))))),
                pathPrefix("tables", () -> pathPrefix(uuidSegment(), table -> pathPrefix("qr", () ->
                        path("rotate", () -> post(() -> manage(p, v, () -> noBody(() ->
                                host.askRouter(v, replyTo -> new TaskRouter.RotateQr(table, p.userId(), replyTo))))))))),
                pathPrefix("stations", () -> stations(p, v)),
                path("config", () -> get(() -> reader(p, v, () -> done(() -> Reply.ok(s.sync().config(v)))))),
                path("bills", () -> get(() -> member(p, v, () -> parameterOptional("status", status ->
                        parameterOptional("limit", limit -> bills(v, status, limit)))))),
                pathPrefix("sync", () -> path("events", () -> post(() -> stationOnly(p, v, () ->
                        object(b -> done(() -> s.sync().apply(v, p.station().id(), b))))))));
    }

    private static final java.util.Set<String> BILL_STATUSES = java.util.Set.of("open", "paying", "paid", "cancelled");

    private Route bills(UUID v, java.util.Optional<String> status, java.util.Optional<String> limit) {
        int n;
        try {
            n = limit.map(Integer::parseInt).orElse(Bills.DEFAULT_LIMIT);
        } catch (NumberFormatException e) {
            return host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_limit"));
        }
        if (n < 1) return host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_limit"));
        if (status.isPresent() && !BILL_STATUSES.contains(status.get())) {
            return host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_status"));
        }
        return done(() -> Reply.ok(s.bills().list(v, status.orElse(null), n)));
    }

    /** A management write that, once it succeeded, tells the venue's sockets what to reload. */
    private Route doThenPublish(UUID venue, String signal, Routes.SqlSupplier<Reply> work) {
        return onSuccess(host.blocking(work), reply -> {
            if (reply.isOk()) host.publish(venue, VenuePublisher.changed(signal));
            return host.reply(reply);
        });
    }

    private Route menu(Principal p, UUID v) {
        return concat(
                pathEnd(() -> get(() -> reader(p, v, () -> done(() -> Reply.ok(s.menu().list(v)))))),
                pathPrefix("categories", () -> concat(
                        pathEnd(() -> post(() -> manage(p, v, () ->
                                object(b -> doThenPublish(v, "menu.changed", () -> s.menu().createCategory(v, p.userId(), b)))))),
                        path(uuidSegment(), id -> concat(
                                put(() -> manage(p, v, () ->
                                        object(b -> doThenPublish(v, "menu.changed", () -> s.menu().updateCategory(v, p.userId(), id, b))))),
                                delete(() -> manage(p, v, () ->
                                        noBody(() -> doThenPublish(v, "menu.changed", () -> s.menu().deleteCategory(v, p.userId(), id))))))))),
                pathPrefix("items", () -> concat(
                        pathEnd(() -> post(() -> manage(p, v, () ->
                                object(b -> doThenPublish(v, "menu.changed", () -> s.menu().createItem(v, p.userId(), b)))))),
                        path(uuidSegment(), id -> concat(
                                put(() -> manage(p, v, () ->
                                        object(b -> doThenPublish(v, "menu.changed", () -> s.menu().updateItem(v, p.userId(), id, b))))),
                                delete(() -> manage(p, v, () ->
                                        noBody(() -> doThenPublish(v, "menu.changed", () -> s.menu().deleteItem(v, p.userId(), id))))))))));
    }

    private Route staff(Principal p, UUID v) {
        return concat(
                pathEnd(() -> concat(
                        get(() -> manage(p, v, () -> done(() -> Reply.ok(s.staff().list(v))))),
                        post(() -> manage(p, v, () -> object(b -> hashed(() -> s.staff().add(v, p, b))))))),
                pathPrefix(uuidSegment(), user -> concat(
                        path("pin", () -> put(() -> manage(p, v, () ->
                                object(b -> hashed(() -> s.staff().setPin(v, p, user, b)))))),
                        path("disable", () -> post(() -> manage(p, v, () -> noBody(() ->
                                onSuccess(host.blocking(() -> s.staff().disable(v, p, user)), reply -> {
                                    // the transaction revoked their sessions; now cut their open sockets
                                    if (reply.isOk()) host.closeUserSockets(user, v, "revoked");
                                    return host.reply(reply);
                                }))))),
                        path("enable", () -> post(() -> manage(p, v, () ->
                                noBody(() -> done(() -> s.staff().enable(v, p, user)))))))));
    }

    private Route sections(Principal p, UUID v) {
        return concat(
                pathEnd(() -> concat(
                        get(() -> member(p, v, () -> done(() -> Reply.ok(s.staff().sections(v))))),
                        post(() -> manage(p, v, () ->
                                object(b -> done(() -> s.staff().createSection(v, p.userId(), b))))))),
                path(uuidSegment(), id -> concat(
                        put(() -> manage(p, v, () ->
                                object(b -> done(() -> s.staff().updateSection(v, p.userId(), id, b))))),
                        delete(() -> manage(p, v, () ->
                                noBody(() -> done(() -> s.staff().deleteSection(v, p.userId(), id))))))));
    }

    private Route settings(Principal p, UUID v) {
        return concat(
                pathEnd(() -> concat(
                        get(() -> manage(p, v, () -> done(() -> Reply.ok(s.venue().settings(v))))),
                        put(() -> manage(p, v, () -> object(b ->
                                host.askRouter(v, replyTo -> new TaskRouter.UpdateSettings(p.userId(), b, replyTo))))))),
                pathPrefix("staff-code", () -> path("rotate", () -> post(() -> manage(p, v, () ->
                        noBody(() -> done(() -> s.venue().rotateStaffCode(v, p.userId()))))))));
    }

    private Route today(UUID v, java.util.Optional<String> date) {
        LocalDate day;
        try {
            day = date.map(LocalDate::parse).orElse(null);
        } catch (DateTimeParseException e) {
            return host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_date"));
        }
        return done(() -> Reply.ok(s.venue().today(v, day)));
    }

    private Route stations(Principal p, UUID v) {
        return concat(
                pathEnd(() -> get(() -> manage(p, v, () -> done(() -> Reply.ok(s.stations().list(v)))))),
                path("pairing-codes", () -> post(() -> ownerOnly(p, v, () ->
                        noBody(() -> done(() -> s.stations().createCode(v, p.userId())))))),
                pathPrefix(uuidSegment(), station -> path("revoke", () -> post(() -> ownerOnly(p, v, () ->
                        noBody(() -> onSuccess(host.blocking(() -> s.stations().revoke(v, station, p.userId())), r -> {
                            if (r.sessionId() != null) host.closeSessionSockets(r.sessionId(), "revoked");
                            return host.reply(r.reply());
                        })))))));
    }

    // ---- POST /api/stations/pair (no session: the code is the credential) ----

    Route pair(String clientAddress) {
        return post(() -> {
            long wait = s.pairLimiter().tryAcquire(clientAddress);
            if (wait > 0) {
                return entity(Unmarshaller.entityToString(), ignored -> respondWithHeader(RetryAfter.create(wait), () ->
                        host.reply(StatusCodes.TOO_MANY_REQUESTS, new ErrorBody("rate_limited"))));
            }
            return host.jsonBody(com.fasterxml.jackson.databind.JsonNode.class, node -> {
                if (!node.isObject()) return host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
                if (!node.path("code").isTextual() || !node.path("publicKeyPem").isTextual() || !node.path("name").isTextual()) {
                    return host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
                }
                return done(() -> s.stations().pair(node.get("code").asText(), node.get("publicKeyPem").asText(),
                        node.get("name").asText()));
            });
        });
    }
}
