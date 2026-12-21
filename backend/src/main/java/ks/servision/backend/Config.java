package ks.servision.backend;

import java.util.Map;

/** Runtime settings, read from environment variables with local-development defaults. */
public record Config(
        String httpHost,
        int httpPort,
        String dbHost,
        int dbPort,
        String dbName,
        String dbUser,
        String dbPassword,
        boolean seed) {

    public static Config fromEnv(Map<String, String> env, String defaultDbName) {
        return new Config(
                env.getOrDefault("SERVISION_HTTP_HOST", "127.0.0.1"),
                Integer.parseInt(env.getOrDefault("SERVISION_HTTP_PORT", "8080")),
                env.getOrDefault("PGHOST", "localhost"),
                Integer.parseInt(env.getOrDefault("PGPORT", "5432")),
                env.getOrDefault("SERVISION_DB_NAME", defaultDbName),
                env.getOrDefault("PGUSER", System.getProperty("user.name")),
                env.getOrDefault("PGPASSWORD", ""),
                "true".equalsIgnoreCase(env.get("SERVISION_SEED")));
    }

    public String jdbcUrl() {
        return jdbcUrl(dbName);
    }

    public String jdbcUrl(String database) {
        return "jdbc:postgresql://" + dbHost + ":" + dbPort + "/" + database;
    }

    public Config withHttpPort(int port) {
        return new Config(httpHost, port, dbHost, dbPort, dbName, dbUser, dbPassword, seed);
    }
}
