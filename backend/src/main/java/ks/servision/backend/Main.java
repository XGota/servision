package ks.servision.backend;

import com.zaxxer.hikari.HikariDataSource;

public final class Main {
    private Main() {}

    public static void main(String[] args) throws Exception {
        ks.servision.backend.Config config = ks.servision.backend.Config.fromEnv(System.getenv(), "servision");
        Settings settings;
        try {
            // before touching the database: no secret key, no start (except with the dev seed)
            settings = Settings.fromEnv(System.getenv(), config.seed());
        } catch (IllegalStateException e) {
            System.err.println("servision backend cannot start: " + e.getMessage());
            System.exit(1);
            return;
        }
        Database.ensureDatabaseExists(config);
        HikariDataSource ds = Database.pool(config);
        Database.migrate(ds, config.seed());

        Server server = Server.start(ds, config.httpHost(), config.httpPort(), settings);
        System.out.println("servision backend listening on http://" + config.httpHost() + ":" + server.port()
                + (config.seed() ? " (dev seed enabled)" : ""));
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            server.close();
            ds.close();
        }));
        server.awaitTermination();
    }
}
