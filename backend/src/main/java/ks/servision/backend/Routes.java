package ks.servision.backend;

import static org.apache.pekko.http.javadsl.server.PathMatchers.segment;
import static org.apache.pekko.http.javadsl.server.PathMatchers.uuidSegment;

import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executor;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;
import ks.servision.backend.AcceptResult.Accepted;
import ks.servision.backend.AcceptResult.AlreadyTaken;
import ks.servision.backend.AcceptResult.Failed;
import ks.servision.backend.AcceptResult.TaskNotFound;
import ks.servision.backend.AcceptResult.UnknownStaff;
import ks.servision.backend.Results.DoneResult;
import ks.servision.backend.Results.GuestResult;
import ks.servision.backend.Results.OverrideResult;
import ks.servision.backend.Views.AlreadyAcceptedBody;
import ks.servision.backend.Views.ConflictBody;
import ks.servision.backend.Views.ErrorBody;
import ks.servision.backend.Views.HealthBody;
import ks.servision.backend.Views.LineRequest;
import ks.servision.backend.Views.OrderRequest;
import ks.servision.backend.Views.AdminLoginRequest;
import ks.servision.backend.Views.LockedBody;
import ks.servision.backend.Views.LoginBody;
import ks.servision.backend.Views.OverrideRequest;
import ks.servision.backend.Views.OwnerLoginRequest;
import ks.servision.backend.Views.StaffLoginRequest;
import ks.servision.backend.Views.TableRef;
import org.apache.pekko.Done;
import org.apache.pekko.NotUsed;
import org.apache.pekko.actor.Cancellable;
import org.apache.pekko.actor.typed.ActorRef;
import org.apache.pekko.actor.typed.ActorSystem;
import org.apache.pekko.actor.typed.Scheduler;
import org.apache.pekko.actor.typed.javadsl.AskPattern;
import org.apache.pekko.http.javadsl.marshallers.jackson.Jackson;
import org.apache.pekko.http.javadsl.marshalling.Marshaller;
import org.apache.pekko.http.javadsl.model.AttributeKeys;
import org.apache.pekko.http.javadsl.model.RequestEntity;
import org.apache.pekko.http.javadsl.model.HttpResponse;
import org.apache.pekko.http.javadsl.model.StatusCode;
import org.apache.pekko.http.javadsl.model.StatusCodes;
import org.apache.pekko.http.javadsl.model.headers.RawHeader;
import org.apache.pekko.http.javadsl.model.headers.RetryAfter;
import org.apache.pekko.http.javadsl.model.ws.BinaryMessage;
import org.apache.pekko.http.javadsl.model.ws.Message;
import org.apache.pekko.http.javadsl.model.ws.TextMessage;
import org.apache.pekko.http.javadsl.server.AllDirectives;
import org.apache.pekko.http.javadsl.server.ExceptionHandler;
import org.apache.pekko.http.javadsl.server.Route;
import org.apache.pekko.http.javadsl.unmarshalling.Unmarshaller;
import org.apache.pekko.japi.Pair;
import org.apache.pekko.stream.Materializer;
import org.apache.pekko.stream.OverflowStrategy;
import org.apache.pekko.stream.javadsl.Flow;
import org.apache.pekko.stream.javadsl.Sink;
import org.apache.pekko.stream.javadsl.Source;
import org.apache.pekko.stream.javadsl.SourceQueueWithComplete;

/** HTTP routes. JDBC reads run on {@code blocking}; every write goes through the venue's TaskRouter. */
public final class Routes extends AllDirectives {
    private static final Set<String> TASK_STATUSES =
            Set.of("open", "accepted", "done", "escalated", "cancelled", "merged");
    private static final Duration ACCEPT_TIMEOUT = Duration.ofSeconds(10);
    private static final int MAX_QUANTITY = 50;
    private static final int MAX_LINES = 50;
    private static final int WS_BUFFER = 256;

    private final Repository repo;
    private final Auth auth;
    private final AuthSettings authSettings;
    private final Executor blocking;
    private final LoginPool loginPool;
    private final LoginLimiter loginLimiter;
    private final ManagementRoutes management;
    private final AdminRoutes adminRoutes;
    /** The system's shared materializer: creating one per message leaks a supervisor actor each time. */
    private final Materializer materializer;
    private final ActorRef<VenueRegistry.Command> registry;
    private final ActorSystem<?> system;
    private final Scheduler scheduler;
    private final RateLimiter guestLimiter;
    private final Set<String> corsOrigins;
    private final TrustedProxies trustedProxies;
    private final Marshaller<Object, RequestEntity> json = Jackson.marshaller(Json.MAPPER);
    /** Open, authenticated WebSockets, so logout, revocation and disabling a member can close them. */
    private final Set<OpenSocket> openSockets = ConcurrentHashMap.newKeySet();

    private record OpenSocket(UUID sessionId, UUID userId, UUID venueId, SourceQueueWithComplete<String> queue) {}

    public Routes(
            Repository repo,
            Auth auth,
            AuthSettings authSettings,
            Executor blocking,
            LoginPool loginPool,
            LoginLimiter loginLimiter,
            ActorRef<VenueRegistry.Command> registry,
            ActorSystem<?> system,
            RateLimiter guestLimiter,
            Set<String> corsOrigins,
            TrustedProxies trustedProxies,
            ManagementRoutes.Services services) {
        this.repo = repo;
        this.auth = auth;
        this.authSettings = authSettings;
        this.blocking = blocking;
        this.loginPool = loginPool;
        this.loginLimiter = loginLimiter;
        this.materializer = Materializer.matFromSystem(system);
        this.registry = registry;
        this.system = system;
        this.scheduler = system.scheduler();
        this.guestLimiter = guestLimiter;
        this.corsOrigins = corsOrigins;
        this.trustedProxies = trustedProxies;
        this.management = new ManagementRoutes(this, services);
        // tasks a disabled member had accepted go back to open: the venue's router publishes them and re-arms timers
        services.staff().onTasksReopened((venue, ids) ->
                registry.tell(new VenueRegistry.Forward(venue, new TaskRouter.Reopened(ids))));
        this.adminRoutes = new AdminRoutes(this, services.platform());
    }

    /**
     * What each endpoint demands. Everything under /api that is not listed PUBLIC sits behind {@link #authenticated},
     * as does any path that matches nothing, so a new route cannot be added unprotected by accident.
     */
    public enum Access { PUBLIC, SESSION }

    public record Endpoint(String method, String path, Access access) {}

    /** The route table, for documentation and for the test that checks every SESSION endpoint answers 401 without a session. */
    public static final List<Endpoint> ENDPOINTS = List.of(
            new Endpoint("GET", "/health", Access.PUBLIC),
            new Endpoint("GET", "/api/guest/{qrToken}", Access.PUBLIC),
            new Endpoint("POST", "/api/guest/{qrToken}/orders", Access.PUBLIC),
            new Endpoint("POST", "/api/guest/{qrToken}/call", Access.PUBLIC),
            new Endpoint("POST", "/api/guest/{qrToken}/bill", Access.PUBLIC),
            new Endpoint("POST", "/api/auth/owner", Access.PUBLIC),
            new Endpoint("POST", "/api/auth/staff", Access.PUBLIC),
            new Endpoint("POST", "/api/auth/admin", Access.PUBLIC),
            new Endpoint("POST", "/api/auth/logout", Access.SESSION),
            new Endpoint("GET", "/api/me", Access.SESSION),
            // owners, managers and admins with a password (not PIN-only staff, not stations)
            new Endpoint("POST", "/api/me/password", Access.SESSION),
            // Expo push tokens of the signed-in user and device (not for stations)
            new Endpoint("POST", "/api/me/push-tokens", Access.SESSION),
            new Endpoint("DELETE", "/api/me/push-tokens/{deviceId}", Access.SESSION),
            // the table and task lists: any member, and a station for its own venue (read only)
            new Endpoint("GET", "/api/venues/{venueId}/tables", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/tasks", Access.SESSION),
            new Endpoint("POST", "/api/tasks/{taskId}/accept", Access.SESSION),
            new Endpoint("POST", "/api/tasks/{taskId}/done", Access.SESSION),
            new Endpoint("POST", "/api/tables/{tableId}/state", Access.SESSION),
            // owner APIs: any member reads the menu and sections; the rest is owner or manager (stations: owner)
            // the menu: any member, and a station of the venue (it reads it down)
            new Endpoint("GET", "/api/venues/{venueId}/menu", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/menu/categories", Access.SESSION),
            new Endpoint("PUT", "/api/venues/{venueId}/menu/categories/{categoryId}", Access.SESSION),
            new Endpoint("DELETE", "/api/venues/{venueId}/menu/categories/{categoryId}", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/menu/items", Access.SESSION),
            new Endpoint("PUT", "/api/venues/{venueId}/menu/items/{itemId}", Access.SESSION),
            new Endpoint("DELETE", "/api/venues/{venueId}/menu/items/{itemId}", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/staff", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/staff", Access.SESSION),
            new Endpoint("PUT", "/api/venues/{venueId}/staff/{userId}/pin", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/staff/{userId}/disable", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/staff/{userId}/enable", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/sections", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/sections", Access.SESSION),
            new Endpoint("PUT", "/api/venues/{venueId}/sections/{sectionId}", Access.SESSION),
            new Endpoint("DELETE", "/api/venues/{venueId}/sections/{sectionId}", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/settings", Access.SESSION),
            new Endpoint("PUT", "/api/venues/{venueId}/settings", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/settings/staff-code/rotate", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/today", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/alerts", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/qr", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/tables/{tableId}/qr/rotate", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/stations", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/stations/pairing-codes", Access.SESSION),
            new Endpoint("POST", "/api/venues/{venueId}/stations/{stationId}/revoke", Access.SESSION),
            // station sync: the venue's station sessions only. config: members and stations. bills: members
            new Endpoint("POST", "/api/venues/{venueId}/sync/events", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/config", Access.SESSION),
            new Endpoint("GET", "/api/venues/{venueId}/bills", Access.SESSION),
            // the pairing code is the credential; a station has no session until it has paired
            new Endpoint("POST", "/api/stations/pair", Access.PUBLIC),
            // platform admin: an admin session only (TOTP login); any other session is a 403
            new Endpoint("POST", "/api/admin/venues", Access.SESSION),
            new Endpoint("GET", "/api/admin/venues", Access.SESSION),
            new Endpoint("GET", "/api/admin/venues/{venueId}", Access.SESSION),
            new Endpoint("POST", "/api/admin/venues/{venueId}/pairing-codes", Access.SESSION),
            new Endpoint("POST", "/api/admin/venues/{venueId}/menu/import", Access.SESSION),
            new Endpoint("GET", "/api/admin/incidents", Access.SESSION),
            new Endpoint("POST", "/api/admin/users/{userId}/disable", Access.SESSION),
            new Endpoint("POST", "/api/admin/users/{userId}/enable", Access.SESSION),
            new Endpoint("POST", "/api/admin/users/{userId}/reset-password", Access.SESSION));

    public Route routes() {
        ExceptionHandler internalError = ExceptionHandler.newBuilder()
                .matchAny(e -> {
                    e.printStackTrace();
                    return complete(StatusCodes.INTERNAL_SERVER_ERROR, new ErrorBody("internal_error"), json);
                })
                .build();
        return handleExceptions(internalError, () -> concat(
                path("health", () -> get(() -> reply(StatusCodes.OK, new HealthBody("ok")))),
                pathPrefix("api", () -> cors(() -> handleExceptions(internalError, () -> concat(
                        pathPrefix("guest", () -> pathPrefix(segment(), token -> concat(
                                pathEnd(() -> get(() -> guestView(token))),
                                path("orders", () -> post(() -> guestOrder(token))),
                                path("call", () -> post(() -> guestAction(token, CALL))),
                                path("bill", () -> post(() -> guestAction(token, BILL)))))),
                        pathPrefix("auth", () -> concat(
                                path("owner", () -> post(() -> gated(this::loginOwner))),
                                path("staff", () -> post(() -> gated(this::loginStaff))),
                                path("admin", () -> post(() -> gated(this::loginAdmin))))),
                        pathPrefix("stations", () -> path("pair", () -> clientAddress(management::pair))),
                        // everything else needs a session; a path that matches nothing is a 401 too
                        authenticated(p -> concat(
                                pathPrefix("me", () -> concat(
                                        pathEnd(() -> get(() -> reply(StatusCodes.OK, p.me()))),
                                        path("password", () -> post(() -> clientAddress(address -> changePassword(p, address)))),
                                        pathPrefix("push-tokens", () -> pushTokens(p)))),
                                pathPrefix("auth", () -> path("logout", () -> post(() -> logout(p)))),
                                pathPrefix("admin", () -> adminRoutes.routes(p)),
                                pathPrefix("venues", () -> pathPrefix(uuidSegment(), venueId -> concat(
                                        path("tables", () -> get(() -> reader(p, venueId, () -> tables(venueId)))),
                                        path("tasks", () -> get(() -> reader(p, venueId, () ->
                                                parameterMap(params -> tasks(venueId, params))))),
                                        management.venue(p, venueId)))),
                                pathPrefix("tasks", () -> pathPrefix(uuidSegment(), taskId -> concat(
                                        path("accept", () -> post(() -> accept(p, taskId))),
                                        path("done", () -> post(() -> done(p, taskId)))))),
                                pathPrefix("tables", () -> pathPrefix(uuidSegment(), tableId ->
                                        path("state", () -> post(() -> overrideState(p, tableId))))))))))),
                // the upgrade itself is open; the socket closes unless its first message authenticates
                pathPrefix("ws", () -> pathPrefix("venues", () ->
                        path(uuidSegment(), venueId -> get(() -> handleWebSocketMessages(socketFlow(venueId))))))));
    }

    // ---- identity ----

    private static final int MAX_CREDENTIAL_CHARS = 1024;

    private Route authenticated(Function<Principal, Route> next) {
        return optionalHeaderValueByName("Authorization", header -> {
            Optional<String> token = header.flatMap(Routes::bearerToken);
            if (token.isEmpty()) return unauthorized();
            return onSuccess(blocking(() -> auth.authenticate(token.get())), principal ->
                    principal.isEmpty() ? unauthorized() : next.apply(principal.get()));
        });
    }

    /** {@code Authorization: Bearer <token>}, scheme case-insensitive. */
    static Optional<String> bearerToken(String header) {
        if (header.length() <= 7 || !header.regionMatches(true, 0, "Bearer ", 0, 7)) return Optional.empty();
        return Optional.of(header.substring(7).trim());
    }

    /** The principal must hold a role at the venue (or 403). */
    private Route member(Principal p, UUID venueId, Supplier<Route> next) {
        return p.role(venueId).isPresent() ? next.get() : forbidden();
    }

    /** Like {@link #member}, but a station session may also read its own venue (the table and task lists only). */
    private Route reader(Principal p, UUID venueId, Supplier<Route> next) {
        return p.canRead(venueId) ? next.get() : forbidden();
    }

    /** True if a credential is too long or has a control character (which could otherwise be mistaken for a separator). */
    private static boolean tooLong(String... values) {
        for (String v : values) {
            if (v != null && (v.length() > MAX_CREDENTIAL_CHARS || Auth.hasControlChar(v))) return true;
        }
        return false;
    }

    private Route loginOwner(String address) {
        return jsonBody(OwnerLoginRequest.class, req -> {
            if (req.email() == null || req.password() == null || tooLong(req.email(), req.password())) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
            }
            return login(() -> auth.loginOwner(req.email(), req.password(), address));
        });
    }

    private Route loginStaff(String address) {
        return jsonBody(StaffLoginRequest.class, req -> {
            if (req.venueCode() == null || req.pin() == null || tooLong(req.venueCode(), req.pin())) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
            }
            return login(() -> auth.loginStaff(req.venueCode(), req.pin(), address));
        });
    }

    private Route loginAdmin(String address) {
        return jsonBody(AdminLoginRequest.class, req -> {
            if (req.email() == null || req.password() == null || req.totp() == null
                    || tooLong(req.email(), req.password(), req.totp())) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
            }
            return login(() -> auth.loginAdmin(req.email(), req.password(), req.totp(), address));
        });
    }

    /** How long a login may wait for a hashing thread before its answer would come too late to matter. */
    static final Duration LOGIN_QUEUE_WAIT = Duration.ofSeconds(8);

    /**
     * The login gate, before the body is even parsed and identical whoever is signing in: every attempt takes a token
     * from its address's bucket, and the global bucket (charged for failed logins only, see {@link #loginResult}) must
     * not be empty; either answers {@code 429 rate_limited} with Retry-After. No lookup of the account, no hashing.
     * (Per-subject lockout, inside the login itself, is separate.)
     */
    private Route gated(Function<String, Route> login) {
        return clientAddress(address -> {
            LoginLimiter.Decision decision = loginLimiter.check(address);
            if (decision.verdict() == LoginLimiter.Verdict.ALLOW) return login.apply(address);
            return entity(Unmarshaller.entityToString(), ignored ->
                    retryLater(StatusCodes.TOO_MANY_REQUESTS, "rate_limited", decision.retryAfterSeconds()));
        });
    }

    /** Real work runs on the bounded login pool; when that is full the answer is 503 with Retry-After. */
    private Route login(SqlSupplier<Auth.Login> attempt) {
        return pooled(attempt, this::loginResult);
    }

    private Route loginResult(Auth.Login result) {
        // only a wrong guess, which cost a hash, is charged to the global bucket
        if (result instanceof Auth.Login.Denied) loginLimiter.recordFailure();
        return switch (result) {
            case Auth.Login.Granted g -> {
                Views.MeBody me = g.principal().me();
                yield reply(StatusCodes.OK, new LoginBody(g.token(), me.session(), me.user(), me.memberships(), me.sections()));
            }
            case Auth.Login.Denied d -> reply(StatusCodes.UNAUTHORIZED, new ErrorBody("invalid_credentials"));
            case Auth.Login.Locked l -> respondWithHeader(RetryAfter.create(l.retryAfterSeconds()), () ->
                    reply(StatusCodes.TOO_MANY_REQUESTS, new LockedBody("locked", l.retryAfterSeconds())));
        };
    }

    /** Runs slow work (password and PIN hashing) on the bounded login pool; a full or stale queue is a 503. */
    <T> Route pooled(SqlSupplier<T> work, Function<T, Route> then) {
        CompletionStage<T> stage;
        try {
            stage = loginPool.submit(work::get, LOGIN_QUEUE_WAIT);
        } catch (LoginPool.Busy busy) {
            return busy();
        }
        // null: dropped from the queue unrun
        return onSuccess(stage.handle((result, error) -> {
            if (error == null) return result;
            Throwable cause = error instanceof java.util.concurrent.CompletionException && error.getCause() != null
                    ? error.getCause() : error;
            if (cause instanceof LoginPool.Expired) return null;
            throw new java.util.concurrent.CompletionException(cause);
        }), result -> result == null ? busy() : then.apply(result));
    }

    private Route busy() {
        return retryLater(StatusCodes.SERVICE_UNAVAILABLE, "busy", 5);
    }

    private Route retryLater(StatusCode status, String error, long seconds) {
        return respondWithHeader(RetryAfter.create(seconds), () -> reply(status, new ErrorBody(error)));
    }

    /**
     * The address the login and pairing limiters charge: the TCP peer's, or, when the peer is one of
     * {@code SERVISION_TRUSTED_PROXIES}, the last {@code X-Forwarded-For} hop that is not itself a trusted proxy
     * (see {@link TrustedProxies}). Without trusted proxies the header is ignored, so it cannot be used to dodge a limit.
     */
    Route clientAddress(Function<String, Route> next) {
        return extractRequest(request -> {
            String peer = request.getAttribute(AttributeKeys.remoteAddress)
                    .flatMap(a -> a.getAddress())
                    .map(java.net.InetAddress::getHostAddress)
                    .orElse("unknown");
            if (trustedProxies.isEmpty()) return next.apply(peer);
            List<String> forwarded = new java.util.ArrayList<>();
            request.getHeaders().forEach(h -> {
                if (h.lowercaseName().equals("x-forwarded-for")) forwarded.add(h.value());
            });
            return next.apply(trustedProxies.clientAddress(peer, forwarded));
        });
    }

    private Route logout(Principal p) {
        return onSuccess(blocking(() -> {
            auth.logout(p);
            return true;
        }), done -> {
            closeSessionSockets(p.sessionId(), "logout");
            return complete(StatusCodes.NO_CONTENT);
        });
    }

    /**
     * {@code POST /api/me/password}: only for a user session (owner, manager or admin login). A PIN-only staff
     * session or a station has no password to change and is refused. Other sessions of the user end with it,
     * sockets included.
     */
    private Route changePassword(Principal p, String address) {
        if (!p.kind().equals("user")) return entity(Unmarshaller.entityToString(), ignored -> forbidden());
        return jsonBody(com.fasterxml.jackson.databind.JsonNode.class, node -> {
            if (!node.isObject() || badPassword(node.get("currentPassword")) || badPassword(node.get("newPassword"))) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
            }
            return pooled(() -> auth.changePassword(p, new Body(node), address), reply -> {
                if (reply.isOk()) closeOtherUserSockets(p.userId(), p.sessionId(), "revoked");
                if (reply.body() instanceof Views.LockedBody locked) {
                    return respondWithHeader(RetryAfter.create(locked.retryAfter()), () -> reply(reply));
                }
                return reply(reply);
            });
        });
    }

    private static boolean badPassword(com.fasterxml.jackson.databind.JsonNode v) {
        return v != null && v.isTextual() && (v.textValue().length() > MAX_CREDENTIAL_CHARS || Auth.hasControlChar(v.textValue()));
    }

    /** {@code POST /api/me/push-tokens} and {@code DELETE /api/me/push-tokens/{deviceId}}: users and staff, not stations. */
    private Route pushTokens(Principal p) {
        if (p.userId() == null) return entity(Unmarshaller.entityToString(), ignored -> forbidden());
        return concat(
                pathEnd(() -> post(() -> jsonBody(com.fasterxml.jackson.databind.JsonNode.class, node ->
                        !node.isObject() ? reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"))
                                : onSuccess(blocking(() -> management.pushTokens().register(p, new Body(node))), this::reply)))),
                path(segment(), deviceId -> delete(() -> entity(Unmarshaller.entityToString(), ignored ->
                        onSuccess(blocking(() -> management.pushTokens().remove(p, deviceId)), this::reply)))));
    }

    private Route unauthorized() {
        return respondWithHeader(RawHeader.create("WWW-Authenticate", "Bearer"), () ->
                reply(StatusCodes.UNAUTHORIZED, new ErrorBody("unauthorized")));
    }

    Route forbidden() {
        return reply(StatusCodes.FORBIDDEN, new ErrorBody("forbidden"));
    }

    /**
     * CORS allow-list: exact origins from SERVISION_CORS_ORIGINS. An allowed origin gets
     * {@code Access-Control-Allow-Origin} (echoing it) and its OPTIONS preflight is answered here; any other
     * origin gets no CORS headers, so the browser refuses the cross-origin call. Empty list: nothing is added.
     * {@code Retry-After} is exposed so the guest page can show the 429 wait.
     */
    private Route cors(java.util.function.Supplier<Route> inner) {
        if (corsOrigins.isEmpty()) return inner.get();
        return respondWithHeader(RawHeader.create("Vary", "Origin"), () ->
                optionalHeaderValueByName("Origin", origin -> {
                    if (origin.isEmpty() || !corsOrigins.contains(origin.get())) return inner.get();
                    return respondWithHeaders(
                            List.of(
                                    RawHeader.create("Access-Control-Allow-Origin", origin.get()),
                                    RawHeader.create("Access-Control-Expose-Headers", "Retry-After")),
                            () -> concat(
                                    options(() -> complete(HttpResponse.create()
                                            .withStatus(StatusCodes.NO_CONTENT)
                                            .addHeader(RawHeader.create("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS"))
                                            .addHeader(RawHeader.create("Access-Control-Allow-Headers", "Content-Type, Authorization, Idempotency-Key"))
                                            .addHeader(RawHeader.create("Access-Control-Max-Age", "600")))),
                                    inner.get()));
                }));
    }

    private Route tables(UUID venueId) {
        return onSuccess(blocking(() -> repo.venueExists(venueId) ? repo.listTables(venueId) : null), tables ->
                tables == null ? venueNotFound() : reply(StatusCodes.OK, tables));
    }

    /**
     * {@code ?status=a,b} (default open), {@code limit} (default 200, at most 500), and for paging {@code before}
     * (exclusive) and {@code since} (inclusive), ISO-8601 instants bounding the tasks' {@code createdAt}. A list of
     * finished statuses only is newest first: pass the last task's {@code createdAt} as {@code before} and its id as {@code beforeId} for the next page.
     */
    private Route tasks(UUID venueId, Map<String, String> params) {
        List<String> statuses = Arrays.stream(params.getOrDefault("status", "open").split(",")).map(String::trim).toList();
        if (!TASK_STATUSES.containsAll(statuses)) {
            return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_status"));
        }
        int limit = Repository.DEFAULT_TASK_LIMIT;
        if (params.containsKey("limit")) {
            try {
                limit = Math.max(1, Math.min(Integer.parseInt(params.get("limit").trim()), Repository.MAX_TASK_LIMIT));
            } catch (NumberFormatException e) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_limit"));
            }
        }
        Instant since;
        Instant before;
        try {
            since = params.containsKey("since") ? Instant.parse(params.get("since").trim()) : null;
            before = params.containsKey("before") ? Instant.parse(params.get("before").trim()) : null;
        } catch (java.time.format.DateTimeParseException e) {
            return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_cursor"));
        }
        UUID beforeId;
        try {
            beforeId = params.containsKey("beforeId") ? UUID.fromString(params.get("beforeId").trim()) : null;
        } catch (IllegalArgumentException e) {
            return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_cursor"));
        }
        int n = limit;
        return onSuccess(blocking(() ->
                repo.venueExists(venueId) ? repo.listTasks(venueId, statuses, n, since, before, beforeId) : null), tasks ->
                tasks == null ? venueNotFound() : reply(StatusCodes.OK, tasks));
    }

    /**
     * Reads a JSON body into {@code type}; a malformed body is a 400. Text with a NUL (which the database cannot
     * store, and would answer with a 500) is a 400 too, except on the station sync endpoint: it records and refuses
     * such events one by one itself.
     */
    <T> Route jsonBody(Class<T> type, Function<T, Route> next) {
        return extractUri(uri -> entity(Unmarshaller.entityToString(), body -> {
            T parsed;
            try {
                com.fasterxml.jackson.databind.JsonNode tree = Json.MAPPER.readTree(body);
                if (tree == null || tree.isMissingNode()) return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
                if (!uri.path().endsWith("/sync/events") && containsNul(tree)) {
                    return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
                }
                parsed = type == com.fasterxml.jackson.databind.JsonNode.class
                        ? type.cast(tree) : Json.MAPPER.treeToValue(tree, type);
            } catch (Exception e) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
            }
            return parsed == null || (parsed instanceof com.fasterxml.jackson.databind.JsonNode n && n.isNull())
                    ? reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body")) : next.apply(parsed);
        }));
    }

    private static boolean containsNul(com.fasterxml.jackson.databind.JsonNode n) {
        if (n.isTextual()) return n.textValue().indexOf('\0') >= 0;
        for (var it = n.fields(); it.hasNext(); ) {
            var e = it.next();
            if (e.getKey().indexOf('\0') >= 0 || containsNul(e.getValue())) return true;
        }
        for (var it = n.elements(); it.hasNext(); ) if (containsNul(it.next())) return true;
        return false;
    }

    /** The task's venue must be one the session belongs to; the acting user is the session's user. */
    private Route taskAction(Principal p, UUID taskId, Function<Views.TaskView, Route> next) {
        return entity(Unmarshaller.entityToString(), ignored ->
                onSuccess(blocking(() -> repo.findTask(taskId)), task -> {
                    if (task.isEmpty()) return reply(StatusCodes.NOT_FOUND, new ErrorBody("task_not_found"));
                    if (p.role(task.get().venueId()).isEmpty()) return forbidden();
                    return next.apply(task.get());
                }));
    }

    private Route accept(Principal p, UUID taskId) {
        return taskAction(p, taskId, task -> {
            CompletionStage<AcceptResult> result = AskPattern.ask(
                    registry,
                    (ActorRef<AcceptResult> replyTo) -> new VenueRegistry.Forward(
                            task.venueId(), new TaskRouter.Accept(taskId, p.userId(), replyTo)),
                    ACCEPT_TIMEOUT,
                    scheduler);
            return onSuccess(result, r -> switch (r) {
                case Accepted a -> reply(StatusCodes.OK, a.task());
                case AlreadyTaken t -> reply(StatusCodes.CONFLICT, new AlreadyAcceptedBody("already_accepted", t.acceptedBy()));
                case TaskNotFound n -> reply(StatusCodes.NOT_FOUND, new ErrorBody("task_not_found"));
                case UnknownStaff u -> forbidden();
                case Failed f -> reply(StatusCodes.INTERNAL_SERVER_ERROR, new ErrorBody("internal_error"));
            });
        });
    }

    private Route done(Principal p, UUID taskId) {
        return taskAction(p, taskId, task -> {
            CompletionStage<DoneResult> result = AskPattern.ask(
                    registry,
                    (ActorRef<DoneResult> replyTo) -> new VenueRegistry.Forward(
                            task.venueId(), new TaskRouter.Done(taskId, p.userId(), replyTo)),
                    ACCEPT_TIMEOUT,
                    scheduler);
            return onSuccess(result, r -> switch (r) {
                case DoneResult.Done d -> reply(StatusCodes.OK, d.task());
                case DoneResult.Conflict c -> reply(StatusCodes.CONFLICT, new ConflictBody(c.error(), c.status(), c.acceptedBy()));
                case DoneResult.TaskNotFound n -> reply(StatusCodes.NOT_FOUND, new ErrorBody("task_not_found"));
                case DoneResult.UnknownStaff u -> forbidden();
                case DoneResult.Failed f -> reply(StatusCodes.INTERNAL_SERVER_ERROR, new ErrorBody("internal_error"));
            });
        });
    }

    /** Owner override: owners and managers of the table's venue only. */
    private Route overrideState(Principal p, UUID tableId) {
        return onSuccess(blocking(() -> repo.findTableVenue(tableId)), venue -> {
            if (venue.isEmpty()) return entity(Unmarshaller.entityToString(), ignored -> tableNotFound());
            if (!p.canManage(venue.get())) return entity(Unmarshaller.entityToString(), ignored -> forbidden());
            return jsonBody(OverrideRequest.class, req -> {
                // away needs a state to return to, so it is not an override target (see overrideTable in packages/domain)
                if (req.state() == null || !TableStates.ALL.contains(req.state()) || req.state().equals("away")) {
                    return reply(StatusCodes.UNPROCESSABLE_ENTITY, new ErrorBody("invalid_state"));
                }
                CompletionStage<OverrideResult> result = AskPattern.ask(
                        registry,
                        (ActorRef<OverrideResult> replyTo) -> new VenueRegistry.Forward(
                                venue.get(), new TaskRouter.OverrideTable(tableId, req.state(), p.userId(), replyTo)),
                        ACCEPT_TIMEOUT,
                        scheduler);
                return onSuccess(result, r -> switch (r) {
                    case OverrideResult.Ok o -> reply(StatusCodes.OK, o.table());
                    case OverrideResult.TableNotFound n -> reply(StatusCodes.NOT_FOUND, new ErrorBody("table_not_found"));
                    case OverrideResult.UnknownStaff u -> forbidden();
                    case OverrideResult.Failed f -> reply(StatusCodes.INTERNAL_SERVER_ERROR, new ErrorBody("internal_error"));
                });
            });
        });
    }

    // ---- guest API: the QR token is the capability ----

    private Route guestView(String token) {
        return onSuccess(blocking(() -> {
            var table = repo.findTableByToken(token);
            return table.isEmpty() ? null : repo.guestView(table.get());
        }), view -> view == null ? tableNotFound() : reply(StatusCodes.OK, view));
    }

    /** Builds the router command for a guest action. */
    @FunctionalInterface
    private interface GuestCommand {
        TaskRouter.Command create(TableRef table, Operations.Idempotency idem, ActorRef<GuestResult> replyTo);
    }

    private static final GuestCommand CALL = TaskRouter.GuestCall::new;
    private static final GuestCommand BILL = TaskRouter.GuestBill::new;

    /**
     * The key as a lower-case canonical UUID (36 characters, 8-4-4-4-12), or null when it is anything else.
     * {@code UUID.fromString} alone also takes short forms such as {@code 1-1-1-1-1}, hence the length and the
     * round-trip. Upper case is accepted and folded, so one UUID is one key.
     */
    static String canonicalUuid(String key) {
        if (key.length() != 36) return null;
        String lower = key.toLowerCase(java.util.Locale.ROOT);
        try {
            return UUID.fromString(lower).toString().equals(lower) ? lower : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /**
     * Token lookup (404), then the per-token rate limit (429), then the {@code Idempotency-Key} header (400 when
     * malformed), then {@code next} with the key scoped to the token, or null when the request has none.
     */
    private Route guestGate(String token, java.util.function.BiFunction<TableRef, Operations.Idempotency, Route> next) {
        return onSuccess(blocking(() -> repo.findTableByToken(token)), table -> {
            if (table.isEmpty()) return tableNotFound();
            long retryAfter = guestLimiter.tryAcquire(token);
            if (retryAfter > 0) {
                return respondWithHeader(RetryAfter.create(retryAfter), () ->
                        reply(StatusCodes.TOO_MANY_REQUESTS, new ErrorBody("rate_limited")));
            }
            return optionalHeaderValueByName("Idempotency-Key", header -> {
                if (header.isEmpty()) return next.apply(table.get(), null);
                String key = header.get().trim();
                String canonical = canonicalUuid(key);
                if (canonical == null) {
                    return entity(Unmarshaller.entityToString(), ignored ->
                            reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_idempotency_key")));
                }
                return next.apply(table.get(), new Operations.Idempotency(token, canonical));
            });
        });
    }

    private Route guestAction(String token, GuestCommand command) {
        return guestGate(token, (table, idem) ->
                entity(Unmarshaller.entityToString(), ignored -> askGuest(table, idem, command)));
    }

    private Route guestOrder(String token) {
        return guestGate(token, (table, idem) -> jsonBody(OrderRequest.class, req -> {
            List<LineRequest> lines = req.lines();
            if (lines == null || lines.stream().anyMatch(l -> l == null || l.menuItemId() == null)) {
                return reply(StatusCodes.BAD_REQUEST, new ErrorBody("invalid_body"));
            }
            if (lines.isEmpty() || lines.size() > MAX_LINES) {
                return reply(StatusCodes.UNPROCESSABLE_ENTITY, new ErrorBody("invalid_lines"));
            }
            if (lines.stream().anyMatch(l -> l.quantity() < 1 || l.quantity() > MAX_QUANTITY)) {
                return reply(StatusCodes.UNPROCESSABLE_ENTITY, new ErrorBody("invalid_quantity"));
            }
            return askGuest(table, idem, (t, key, replyTo) -> new TaskRouter.GuestOrder(t, lines, key, replyTo));
        }));
    }

    private Route askGuest(TableRef table, Operations.Idempotency idem, GuestCommand command) {
        CompletionStage<GuestResult> result = AskPattern.ask(
                registry,
                (ActorRef<GuestResult> replyTo) ->
                        new VenueRegistry.Forward(table.venueId(), command.create(table, idem, replyTo)),
                ACCEPT_TIMEOUT,
                scheduler);
        return onSuccess(result, r -> switch (r) {
            case GuestResult.Ok ok -> reply(StatusCodes.CREATED, ok.body());
            case GuestResult.Rejected rej -> reply(switch (rej.error()) {
                case "unknown_menu_item" -> StatusCodes.UNPROCESSABLE_ENTITY;
                case "table_closed", "idempotency_conflict" -> StatusCodes.CONFLICT;
                case "too_many_visits" -> StatusCodes.TOO_MANY_REQUESTS;
                default -> StatusCodes.NOT_FOUND;
            }, new ErrorBody(rej.error()));
            case GuestResult.Failed f -> reply(StatusCodes.INTERNAL_SERVER_ERROR, new ErrorBody("internal_error"));
        });
    }

    // ---- WebSocket ----

    private static final int AWAITING_AUTH = 0;
    private static final int AUTHENTICATING = 1;
    private static final int OPEN = 2;
    private static final int CLOSED = 3;
    private static final Duration MAX_EXPIRY_TIMER = Duration.ofDays(200);

    /**
     * A socket receives nothing until its first message, {@code {"type":"auth","token":"…"}}, arrives within
     * {@code wsAuthTimeout} and names a session that may see this venue. Anything else (no message, a bad
     * message, a bad token, another venue's token) gets {@code auth.failed} and a close. Pekko HTTP offers no way
     * to choose the close code, so the close is a normal 1000 and {@code auth.failed} is the signal.
     * Each connection has its own bounded queue, registered with the venue's publisher only after authentication.
     */
    private Flow<Message, Message, NotUsed> socketFlow(UUID venueId) {
        Pair<SourceQueueWithComplete<String>, Source<String, NotUsed>> queue =
                Source.<String>queue(WS_BUFFER, OverflowStrategy.dropHead()).preMaterialize(system);
        SourceQueueWithComplete<String> out = queue.first();
        AtomicInteger state = new AtomicInteger(AWAITING_AUTH);
        Cancellable authTimeout = scheduler.scheduleOnce(authSettings.wsAuthTimeout(), () -> {
            if (state.compareAndSet(AWAITING_AUTH, CLOSED)) endSocket(out, "auth.failed", "timeout");
        }, system.executionContext());
        out.watchCompletion().whenComplete((d, e) -> {
            state.set(CLOSED);
            authTimeout.cancel();
        });
        Sink<Message, CompletionStage<Done>> in = Sink.foreach(m -> {
            if (state.compareAndSet(AWAITING_AUTH, AUTHENTICATING)) {
                authTimeout.cancel();
                firstMessage(m, venueId, out, state);
            } else {
                drain(m); // clients send nothing else we act on
            }
        });
        return Flow.fromSinkAndSource(in, queue.second().<Message>map(text -> TextMessage.create(text)));
    }

    private void firstMessage(Message m, UUID venueId, SourceQueueWithComplete<String> out, AtomicInteger state) {
        if (!m.isText()) {
            drain(m);
            if (state.compareAndSet(AUTHENTICATING, CLOSED)) endSocket(out, "auth.failed", "invalid_message");
            return;
        }
        m.asTextMessage()
                .toStrict(2000, materializer)
                .thenCompose(strict -> {
                    Optional<String> token = tokenOf(strict.text());
                    // null: the message was not an auth message
                    return token.isEmpty()
                            ? CompletableFuture.<Optional<Principal>>completedFuture(null)
                            : blocking(() -> auth.authenticate(token.get()));
                })
                .whenComplete((principal, error) -> {
                    if (error != null || principal == null) {
                        if (state.compareAndSet(AUTHENTICATING, CLOSED)) endSocket(out, "auth.failed", "invalid_message");
                    } else if (principal.isEmpty() || !principal.get().canSubscribe(venueId)) {
                        // a wrong token and another venue's token look the same
                        if (state.compareAndSet(AUTHENTICATING, CLOSED)) endSocket(out, "auth.failed", "unauthorized");
                    } else {
                        subscribeSocket(principal.get(), venueId, out, state);
                    }
                });
    }

    private void subscribeSocket(Principal p, UUID venueId, SourceQueueWithComplete<String> out, AtomicInteger state) {
        AskPattern.<VenueRegistry.Command, Done>ask(
                        registry,
                        replyTo -> new VenueRegistry.Subscribe(venueId, out, replyTo),
                        ACCEPT_TIMEOUT,
                        scheduler)
                .whenComplete((done, error) -> {
                    if (error != null || !state.compareAndSet(AUTHENTICATING, OPEN)) {
                        if (error != null && state.compareAndSet(AUTHENTICATING, CLOSED)) {
                            endSocket(out, "auth.failed", "unavailable");
                        }
                        return;
                    }
                    OpenSocket socket = new OpenSocket(p.sessionId(), p.userId(), venueId, out);
                    openSockets.add(socket);
                    // a station that keeps its socket open is alive: keep its last-seen fresh while it stays open
                    Cancellable heartbeat = p.isStation() ? scheduler.scheduleWithFixedDelay(
                            authSettings.stationHeartbeat(), authSettings.stationHeartbeat(), () -> blockingTouch(p.sessionId()), system.executionContext()) : null;
                    long ms = Math.min(
                            Math.max(0, Duration.between(authSettings.clock().instant(), p.expiresAt()).toMillis()),
                            MAX_EXPIRY_TIMER.toMillis());
                    Cancellable expiry = scheduler.scheduleOnce(
                            Duration.ofMillis(ms), () -> endSocket(out, "auth.ended", "expired"), system.executionContext());
                    out.watchCompletion().whenComplete((d, e) -> {
                        expiry.cancel();
                        if (heartbeat != null) heartbeat.cancel();
                        openSockets.remove(socket);
                    });
                    out.offer(socketMessage("auth.ok", "venueId", venueId.toString()));
                    // a revoke or disable may have committed after this session was authenticated and before the
                    // socket was registered (so its close sweep missed it): check again now that it is registered
                    blocking(() -> auth.canSubscribe(p.sessionId(), venueId)).whenComplete((still, stillError) -> {
                        if (stillError != null || !still) endSocket(out, "auth.ended", "revoked");
                    });
                });
    }

    private void blockingTouch(UUID sessionId) {
        blocking(() -> {
            auth.touchStation(sessionId);
            return true;
        });
    }

    private void closeSockets(Predicate<OpenSocket> which, String reason) {
        openSockets.stream().filter(which).forEach(s -> endSocket(s.queue(), "auth.ended", reason));
    }

    void closeSessionSockets(UUID sessionId, String reason) {
        closeSockets(s -> s.sessionId().equals(sessionId), reason);
    }

    /** Every socket the user has open anywhere (a global disable). */
    void closeAllUserSockets(UUID userId, String reason) {
        closeSockets(s -> userId.equals(s.userId()), reason);
    }

    /** Every socket the user has open except those of one session (a password change keeps the session that made it). */
    void closeOtherUserSockets(UUID userId, UUID keepSession, String reason) {
        closeSockets(s -> userId.equals(s.userId()) && !s.sessionId().equals(keepSession), reason);
    }

    /** Every socket the user has open on the venue, whichever session it came in with. */
    void closeUserSockets(UUID userId, UUID venueId, String reason) {
        closeSockets(s -> userId.equals(s.userId()) && s.venueId().equals(venueId), reason);
    }

    /** Tells the client why, then completes the stream, which makes the server send its close frame. */
    private static void endSocket(SourceQueueWithComplete<String> out, String type, String reason) {
        out.offer(socketMessage(type, "reason", reason));
        out.complete();
    }

    private static String socketMessage(String type, String key, String value) {
        try {
            return Json.MAPPER.writeValueAsString(Map.of("type", type, key, value));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The token of an {@code {"type":"auth","token":…}} message, if that is what the text is. */
    static Optional<String> tokenOf(String text) {
        try {
            var node = Json.MAPPER.readTree(text);
            if (node != null && "auth".equals(node.path("type").asText(null)) && node.path("token").isTextual()) {
                return Optional.of(node.get("token").asText());
            }
        } catch (Exception e) {
            // not JSON: falls through
        }
        return Optional.empty();
    }

    private void drain(Message m) {
        if (m.isText() && !m.asTextMessage().isStrict()) {
            m.asTextMessage().getStreamedText().runWith(Sink.ignore(), system);
        } else if (!m.isText() && !m.asBinaryMessage().isStrict()) {
            ((BinaryMessage) m).getStreamedData().runWith(Sink.ignore(), system);
        }
    }

    private Route tableNotFound() {
        return reply(StatusCodes.NOT_FOUND, new ErrorBody("table_not_found"));
    }

    private Route venueNotFound() {
        return reply(StatusCodes.NOT_FOUND, new ErrorBody("venue_not_found"));
    }

    Route reply(StatusCode status, Object body) {
        return complete(status, body, json);
    }

    /** A management operation's answer: its status and JSON body, or an empty 204. */
    Route reply(Reply r) {
        return r.body() == null ? complete(StatusCodes.get(r.status())) : complete(StatusCodes.get(r.status()), r.body(), json);
    }

    /** Asks the venue's TaskRouter and answers with its reply. */
    Route askRouter(UUID venueId, Function<ActorRef<Reply>, TaskRouter.Command> command) {
        CompletionStage<Reply> result = AskPattern.ask(
                registry,
                (ActorRef<Reply> replyTo) -> new VenueRegistry.Forward(venueId, command.apply(replyTo)),
                ACCEPT_TIMEOUT,
                scheduler);
        return onSuccess(result, this::reply);
    }

    @FunctionalInterface
    interface SqlSupplier<T> {
        T get() throws SQLException;
    }

    /** Tells every WebSocket of the venue something that was not decided by its TaskRouter. */
    void publish(UUID venueId, String json) {
        registry.tell(new VenueRegistry.Publish(venueId, json));
    }

    <T> CompletionStage<T> blocking(SqlSupplier<T> work) {
        return blocking(work, blocking);
    }

    private <T> CompletionStage<T> blocking(SqlSupplier<T> work, Executor executor) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                return work.get();
            } catch (SQLException e) {
                throw new RuntimeException(e);
            }
        }, executor);
    }
}
