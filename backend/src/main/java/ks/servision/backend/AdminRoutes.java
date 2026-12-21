package ks.servision.backend;

import static org.apache.pekko.http.javadsl.server.PathMatchers.uuidSegment;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CompletionStage;
import java.util.function.Function;
import java.util.function.Supplier;
import org.apache.pekko.http.javadsl.model.StatusCodes;
import org.apache.pekko.http.scaladsl.model.EntityStreamSizeException;
import org.apache.pekko.http.javadsl.server.AllDirectives;
import org.apache.pekko.http.javadsl.server.Route;
import org.apache.pekko.http.javadsl.unmarshalling.Unmarshaller;
import ks.servision.backend.Views.ErrorBody;

/**
 * The platform admin APIs under {@code /api/admin}. They sit behind the session filter and then demand an admin
 * session (one that passed the TOTP check, {@link Principal#admin()}): any other session, including the same user's
 * ordinary owner session, is a 403.
 */
final class AdminRoutes extends AllDirectives {
    private final Routes host;
    private final PlatformAdmin admin;

    AdminRoutes(Routes host, PlatformAdmin admin) {
        this.host = host;
        this.admin = admin;
    }

    /** The routes below {@code /api/admin}. */
    Route routes(Principal p) {
        if (!p.admin()) return deny();
        return concat(
                pathPrefix("venues", () -> concat(
                        pathEnd(() -> concat(
                                get(() -> done(() -> Reply.ok(admin.listVenues()))),
                                post(() -> object(b -> hashed(() -> admin.createVenue(p.userId(), b)))))),
                        pathPrefix(uuidSegment(), venue -> concat(
                                pathEnd(() -> get(() -> done(() -> {
                                    AdminViews.VenueDetail detail = admin.venue(venue);
                                    return detail == null ? Reply.notFound("venue_not_found") : Reply.ok(detail);
                                }))),
                                path("pairing-codes", () -> post(() -> noBody(() ->
                                        done(() -> admin.createPairingCode(venue, p.userId()))))),
                                pathPrefix("menu", () -> path("import", () -> post(() -> importMenu(p, venue)))))))),
                path("incidents", () -> get(() -> done(() -> Reply.ok(admin.incidents())))),
                pathPrefix("users", () -> pathPrefix(uuidSegment(), user -> concat(
                        path("disable", () -> post(() -> noBody(() ->
                                onSuccess(host.blocking(() -> admin.disableUser(p.userId(), user)), reply -> {
                                    // the transaction revoked their sessions; now cut their open sockets
                                    if (reply.isOk()) host.closeAllUserSockets(user, "revoked");
                                    return host.reply(reply);
                                })))),
                        path("enable", () -> post(() -> noBody(() ->
                                done(() -> admin.enableUser(p.userId(), user))))),
                        path("reset-password", () -> post(() -> noBody(() ->
                                host.pooled(() -> admin.resetOwnerPassword(p.userId(), user), reply -> {
                                    // their sessions were revoked in the transaction; now cut their open sockets
                                    if (reply.isOk()) host.closeAllUserSockets(user, "revoked");
                                    return host.reply(reply);
                                }))))))));
    }

    /**
     * {@code ?dryRun=true|false} (default true: nothing is written unless the caller says so) and a text/csv body of
     * at most {@link MenuCsv#MAX_BYTES}; a larger one is a 413. The content type is not checked.
     */
    private Route importMenu(Principal p, UUID venue) {
        return parameterOptional("dryRun", param -> {
            String value = param.orElse("true");
            if (!value.equals("true") && !value.equals("false")) {
                return noBody(() -> host.reply(Reply.invalid("invalid_dryRun")));
            }
            boolean dryRun = value.equals("true");
            return csvBody(bytes -> done(() -> admin.importMenu(venue, p.userId(), bytes, dryRun)));
        });
    }

    private static final long BODY_TIMEOUT_MS = 10_000;

    /** The request body as bytes, or a JSON 413 when it is longer than {@link MenuCsv#MAX_BYTES}. */
    private Route csvBody(Function<byte[], Route> next) {
        return extractRequestEntity(entity -> extractMaterializer(materializer -> {
            CompletionStage<Optional<byte[]>> body = entity.withSizeLimit(MenuCsv.MAX_BYTES)
                    .toStrict(BODY_TIMEOUT_MS, materializer)
                    .thenApply(strict -> Optional.of(strict.getData().toArray()))
                    .exceptionally(error -> {
                        Throwable cause = error instanceof CompletionException && error.getCause() != null ? error.getCause() : error;
                        if (cause instanceof EntityStreamSizeException) return Optional.empty();
                        throw error instanceof CompletionException ce ? ce : new CompletionException(error);
                    });
            return onSuccess(body, bytes -> bytes.isPresent() ? next.apply(bytes.get())
                    : host.reply(StatusCodes.REQUEST_ENTITY_TOO_LARGE, new ErrorBody("payload_too_large")));
        }));
    }

    // ---- helpers, as in ManagementRoutes ----

    /** 403, after reading the body so the connection stays usable. */
    private Route deny() {
        return entity(Unmarshaller.entityToString(), ignored -> host.forbidden());
    }

    private Route object(Function<Body, Route> next) {
        return host.jsonBody(com.fasterxml.jackson.databind.JsonNode.class, node ->
                node.isObject() ? next.apply(new Body(node)) : host.reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body")));
    }

    private Route noBody(Supplier<Route> next) {
        return entity(Unmarshaller.entityToString(), ignored -> next.get());
    }

    private Route done(Routes.SqlSupplier<Reply> work) {
        return onSuccess(host.blocking(work), host::reply);
    }

    /** Slow work (password hashing) on the login pool. */
    private Route hashed(Routes.SqlSupplier<Reply> work) {
        return host.pooled(work, host::reply);
    }
}
