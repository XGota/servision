package ks.servision.backend;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Properties;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.configuration.FluentConfiguration;

/** Connection pool, database bootstrap and Flyway set-up. */
public final class Database {
    private static final Pattern SAFE_NAME = Pattern.compile("[A-Za-z0-9_]+");

    /** SQLState of "database does not exist". */
    private static final String MISSING_DATABASE = "3D000";

    private Database() {}

    /** Connects to the target database; only if it does not exist, creates it through the maintenance database. */
    public static void ensureDatabaseExists(Config config) throws SQLException {
        if (!SAFE_NAME.matcher(config.dbName()).matches()) {
            throw new IllegalArgumentException("Unsafe database name: " + config.dbName());
        }
        Properties props = new Properties();
        props.setProperty("user", config.dbUser());
        if (!config.dbPassword().isEmpty()) props.setProperty("password", config.dbPassword());
        // the target first: a role limited to the app database cannot open the maintenance one
        try (Connection c = DriverManager.getConnection(config.jdbcUrl(), props)) {
            return;
        } catch (SQLException e) {
            if (!MISSING_DATABASE.equals(e.getSQLState())) throw e;
        }
        try (Connection c = DriverManager.getConnection(config.jdbcUrl("postgres"), props)) {
            try (PreparedStatement ps = c.prepareStatement("select 1 from pg_database where datname = ?")) {
                ps.setString(1, config.dbName());
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) return;
                }
            }
            try (var st = c.createStatement()) {
                st.execute("create database \"" + config.dbName() + "\"");
            }
        }
    }

    public static HikariDataSource pool(Config config) {
        HikariConfig hc = new HikariConfig();
        hc.setJdbcUrl(config.jdbcUrl());
        hc.setUsername(config.dbUser());
        if (!config.dbPassword().isEmpty()) hc.setPassword(config.dbPassword());
        hc.setMaximumPoolSize(10);
        hc.setPoolName("servision-db");
        return new HikariDataSource(hc);
    }

    /**
     * Flyway configuration. The dev seed lives in its own location and is only included when asked.
     * Clean stays disabled here; tests enable it on the returned configuration.
     */
    public static FluentConfiguration flywayConfig(DataSource ds, boolean seed) {
        return Flyway.configure()
                .dataSource(ds)
                .locations(seed
                        ? new String[] {"classpath:db/migration", "classpath:db/seed"}
                        : new String[] {"classpath:db/migration"})
                // the seed is a repeatable migration: a database seeded earlier must still start
                // without SERVISION_SEED (its applied R__ entry is then unresolved locally).
                // Versioned migrations stay strict: an applied V that vanished from the code fails.
                .ignoreMigrationPatterns("repeatable:missing", "*:future");
    }

    public static void migrate(DataSource ds, boolean seed) {
        flywayConfig(ds, seed).load().migrate();
    }
}
