package ks.servision.backend;

import com.typesafe.config.Config;
import com.typesafe.config.ConfigFactory;
import java.sql.SQLException;
import java.time.Duration;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.sql.DataSource;
import org.apache.pekko.actor.typed.ActorSystem;
import org.apache.pekko.http.javadsl.Http;
import org.apache.pekko.http.javadsl.ServerBinding;

/** Wires the actor system, JDBC executor and HTTP binding. Start with {@link #start}. */
public final class Server implements AutoCloseable {
    static final int GUEST_ACTIONS_PER_MINUTE = 5;
    /** Password and PIN hashing is deliberately slow; it gets its own threads and a bounded queue. */
    static final int LOGIN_THREADS = 4;
    static final int LOGIN_QUEUE = 64;
    /** Pairing attempts per client address and minute (the code is the only credential). */
    static final int PAIR_ATTEMPTS_PER_MINUTE = 10;

    private final ActorSystem<VenueRegistry.Command> system;
    private final ExecutorService jdbcExecutor;
    private final LoginPool loginPool;
    private final LoginLimiter loginLimiter;
    private final ServerBinding binding;

    private Server(
            ActorSystem<VenueRegistry.Command> system,
            ExecutorService jdbcExecutor,
            LoginPool loginPool,
            LoginLimiter loginLimiter,
            ServerBinding binding) {
        this.system = system;
        this.jdbcExecutor = jdbcExecutor;
        this.loginPool = loginPool;
        this.loginLimiter = loginLimiter;
        this.binding = binding;
    }

    public static Server start(DataSource ds, String host, int port, Settings settings) {
        Repository repo = new Repository(ds);
        Operations ops = new Operations(ds);
        java.util.List<java.util.UUID> venueIds;
        try {
            venueIds = repo.listVenueIds();
        } catch (SQLException e) {
            throw new IllegalStateException("cannot list venues", e);
        }
        Config conf = ConfigFactory.parseString("pekko.http.server.websocket.periodic-keep-alive-max-idle = "
                        + settings.wsPing().toMillis() + "ms\n"
                        // the peer address, for the login and pairing limiters
                        + "pekko.http.server.remote-address-attribute = on")
                .withFallback(ConfigFactory.load());
        java.time.Clock clock = settings.auth().clock();
        VenueAdmin venueAdmin = new VenueAdmin(ds, clock, settings.escalation());
        PushTokens pushTokens = new PushTokens(ds, clock);
        PushNotifier push = new PushNotifier(pushTokens, settings.push());
        ActorSystem<VenueRegistry.Command> system = ActorSystem.create(
                VenueRegistry.create(repo, ops, venueAdmin, settings.escalation(), push, venueIds), "servision", conf);
        ExecutorService jdbcExecutor = Executors.newFixedThreadPool(8, r -> {
            Thread t = new Thread(r, "servision-jdbc");
            t.setDaemon(true);
            return t;
        });
        LoginPool loginPool = new LoginPool(LOGIN_THREADS, LOGIN_QUEUE);
        RateLimiter guestLimiter = new RateLimiter(GUEST_ACTIONS_PER_MINUTE, Duration.ofMinutes(1), settings.rateLimitClock());
        RateLimiter pairLimiter = new RateLimiter(PAIR_ATTEMPTS_PER_MINUTE, Duration.ofMinutes(1), settings.rateLimitClock());
        LoginLimiter loginLimiter = new LoginLimiter(settings.rateLimitClock(), settings.loginLimits());
        Auth auth = new Auth(ds, settings.auth());
        Stations stations = new Stations(ds, clock);
        ManagementRoutes.Services services = new ManagementRoutes.Services(
                new MenuAdmin(ds, clock), new StaffAdmin(ds, clock), venueAdmin, stations, pairLimiter,
                new PlatformAdmin(ds, clock, venueAdmin, stations),
                new StationSync(ds, clock), new Bills(ds), pushTokens);
        Routes routes = new Routes(repo, auth, settings.auth(), jdbcExecutor, loginPool, loginLimiter, system, system,
                guestLimiter, settings.corsOrigins(), settings.trustedProxies(), services);
        ServerBinding binding = Http.get(system)
                .newServerAt(host, port)
                .bind(routes.routes())
                .toCompletableFuture()
                .join();
        return new Server(system, jdbcExecutor, loginPool, loginLimiter, binding);
    }

    /** For tests that act as another client address. */
    LoginLimiter loginLimiter() {
        return loginLimiter;
    }

    /** For tests that inspect the actor system. */
    ActorSystem<VenueRegistry.Command> system() {
        return system;
    }

    public int port() {
        return binding.localAddress().getPort();
    }

    public void awaitTermination() {
        system.getWhenTerminated().toCompletableFuture().join();
    }

    @Override
    public void close() {
        binding.terminate(java.time.Duration.ofSeconds(3)).toCompletableFuture().join();
        system.terminate();
        system.getWhenTerminated().toCompletableFuture().join();
        jdbcExecutor.shutdown();
        loginPool.close();
    }
}
