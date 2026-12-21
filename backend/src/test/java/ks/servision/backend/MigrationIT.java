package ks.servision.backend;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

class MigrationIT {
    @Test
    void v2BackfillsTokensOfADatabaseSeededBeforeItAndTheSeedThenSetsKnownTokens() throws Exception {
        try (Harness h = Harness.open()) {
            var clean = Database.flywayConfig(h.ds, false).cleanDisabled(false).load();
            clean.clean();
            // a database as slice 1 left it: V1 only, one hand-seeded table without a token
            Database.flywayConfig(h.ds, false).target("1").load().migrate();
            h.update("insert into venue (id, name) values ('00000000-0000-4000-8000-000000000001', 'Kafe Liria')");
            h.update("insert into area (id, venue_id, name) values ('00000000-0000-4000-8000-000000000011',"
                    + " '00000000-0000-4000-8000-000000000001', 'Salla')");
            h.update("insert into dining_table (id, venue_id, area_id, label, seats) values"
                    + " ('00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000001',"
                    + " '00000000-0000-4000-8000-000000000011', 'T1', 2),"
                    + " ('00000000-0000-4000-8000-000000000299', '00000000-0000-4000-8000-000000000001',"
                    + " '00000000-0000-4000-8000-000000000011', 'T99', 2)");

            // upgrade without the seed: every existing table gets a random token
            Database.migrate(h.ds, false);
            for (String token : h.strings("select qr_token from dining_table")) {
                assertTrue(token.matches("[0-9a-f]{32}"), token);
            }
            assertEquals(2, h.count("select count(distinct qr_token) from dining_table"));

            // then the seed: the seeded table gets its known token, other tables keep theirs
            Database.migrate(h.ds, true);
            assertEquals("liria-t1", h.strings("select qr_token from dining_table where label = 'T1'").get(0));
            assertEquals(8, h.count("select count(*) from dining_table where qr_token like 'liria-t_'"));
            assertTrue(h.strings("select qr_token from dining_table where label = 'T99'").get(0).matches("[0-9a-f]{32}"));
        }
    }

    @Test
    void v4FoldsStaffUsersIntoUsersAndMembershipsKeepingTheirIds() throws Exception {
        try (Harness h = Harness.open()) {
            var clean = Database.flywayConfig(h.ds, false).cleanDisabled(false).load();
            clean.clean();
            // a database as slice 2 left it: staff, a task one of them accepted, a table assigned to another
            Database.flywayConfig(h.ds, false).target("3").load().migrate();
            h.update("insert into venue (id, name) values ('00000000-0000-4000-8000-000000000001', 'Kafe Liria')");
            h.update("insert into area (id, venue_id, name) values ('00000000-0000-4000-8000-000000000011',"
                    + " '00000000-0000-4000-8000-000000000001', 'Salla')");
            h.update("insert into dining_table (id, venue_id, area_id, label, seats) values"
                    + " ('00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000001',"
                    + " '00000000-0000-4000-8000-000000000011', 'T1', 2)");
            h.update("insert into staff_user (id, venue_id, display_name, role) values"
                    + " ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 'Arta', 'waiter'),"
                    + " ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000001', 'Drita', 'owner'),"
                    + " ('00000000-0000-4000-8000-000000000104', '00000000-0000-4000-8000-000000000001', 'Besa', 'co_manager')");
            h.update("insert into task (id, venue_id, table_id, type, priority, status, accepted_by) values"
                    + " ('00000000-0000-4000-8000-000000000501', '00000000-0000-4000-8000-000000000001',"
                    + " '00000000-0000-4000-8000-000000000201', 'call', 'high', 'accepted',"
                    + " '00000000-0000-4000-8000-000000000101')");
            h.update("insert into table_state (table_id, state, assigned_user_id) values"
                    + " ('00000000-0000-4000-8000-000000000201', 'seated', '00000000-0000-4000-8000-000000000101')");

            Database.migrate(h.ds, false);

            assertEquals(List.of("Arta", "Besa", "Drita"), h.strings("select display_name from app_user order by display_name"));
            assertEquals(List.of("Arta|waiter", "Besa|manager", "Drita|owner"), h.strings(
                    "select u.display_name || '|' || m.role from membership m join app_user u on u.id = m.user_id"
                            + " order by u.display_name"));
            assertEquals(3, h.count("select count(*) from membership where venue_id = '00000000-0000-4000-8000-000000000001'"));
            // the foreign keys now point at app_user and the data still joins up
            assertEquals("Arta", h.strings("select u.display_name from task t join app_user u on u.id = t.accepted_by").get(0));
            assertEquals("Arta", h.strings("select u.display_name from table_state s join app_user u on u.id = s.assigned_user_id").get(0));
            assertEquals(0, h.count("select count(*) from pg_class where relname = 'staff_user'"));
            // no credentials were invented: nobody can sign in until an owner sets them
            assertEquals(0, h.count("select count(*) from app_user where password_hash is not null or email is not null"));

            // the dev seed then gives the known users their logins without touching their ids
            Database.migrate(h.ds, true);
            // Arta (migrated) and Blerim (new in the seed) both get a PIN
            assertEquals(2, h.count("select count(*) from staff_pin"));
            assertEquals(2, h.count("select count(*) from membership m where m.user_id in"
                    + " ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000103')"));

            // Drita already existed without credentials (copied by V4); the seed fills them in, so all logins work
            h.startServer(Settings.withoutEscalation());
            var owner = h.post("/api/auth/owner", Harness.ownerBody(Harness.DRITA_EMAIL, Harness.DRITA_PASSWORD));
            assertEquals(200, owner.status());
            assertEquals("owner", owner.body().at("/memberships/0/role").asText());
            var admin = h.post("/api/auth/admin",
                    Harness.adminBody(Harness.OPS_EMAIL, Harness.OPS_PASSWORD, Harness.opsTotp(java.time.Instant.now())));
            assertEquals(200, admin.status());
            assertTrue(admin.body().at("/session/admin").asBoolean());
            assertEquals(200, h.post("/api/auth/staff", Harness.staffBody("LIRIA", "1234")).status());
        }
    }
}
