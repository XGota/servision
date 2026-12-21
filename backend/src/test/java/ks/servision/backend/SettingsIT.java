package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.staffBody;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.Test;

/** Venue settings (name, languages, thresholds applied live, staff code) and QR tokens. */
class SettingsIT {
    static final String SETTINGS = "/api/venues/" + VENUE + "/settings";
    static final String HOUR = "3600000";

    static Settings hourly() {
        return Settings.withoutEscalation().withEscalation(
                Escalation.of(Duration.ofHours(1), Duration.ofHours(1), Duration.ofHours(1)));
    }

    String status(Harness h, String taskId) throws Exception {
        return h.strings("select status || ':' || escalation_level from task where id = ?::uuid", taskId).get(0);
    }

    @Test
    void settingsAreReadAndChangedByOwnersAndManagersOnly() throws Exception {
        try (Harness h = Harness.start(hourly())) {
            String owner = h.owner();
            Resp r = h.get(owner, SETTINGS);
            assertEquals(200, r.status());
            assertEquals("Kafe Liria", r.body().get("name").asText());
            assertEquals("LIRIA", r.body().get("staffCode").asText());
            assertEquals("Europe/Belgrade", r.body().get("timezone").asText());
            assertEquals("[\"sq\",\"en\"]", r.body().get("languages").toString());
            assertEquals(3_600_000, r.body().at("/escalationMs/high").asInt());
            assertEquals(10, r.body().get("tableAlertMinutes").asInt());

            Resp upd = h.put(owner, SETTINGS, "{\"name\":\"Kafe Liria 2\",\"languages\":[\"sq\",\"en\",\"sr\"],\"tableAlertMinutes\":15}");
            assertEquals(200, upd.status());
            assertEquals("Kafe Liria 2", upd.body().get("name").asText());
            assertEquals("[\"sq\",\"en\",\"sr\"]", upd.body().get("languages").toString());
            assertEquals(15, upd.body().get("tableAlertMinutes").asInt());
            assertEquals("Kafe Liria 2", h.get(owner, "/api/me").body().at("/memberships/0/venueName").asText());
            assertEquals("Kafe Liria 2", h.get("/api/guest/" + token(1)).body().at("/venue/name").asText());
            assertEquals(1, h.count("select count(*) from audit_log where action = 'settings.update' and actor_user_id = ?::uuid", Harness.DRITA));

            // validation
            for (String bad : new String[] {"{\"name\":\"\"}", "{\"languages\":[]}", "{\"languages\":[\"sq\",\"sq\"]}",
                    "{\"languages\":[\"english\"]}", "{\"languages\":\"sq\"}", "{\"tableAlertMinutes\":0}",
                    "{\"tableAlertMinutes\":241}", "{\"escalationMs\":{\"high\":500}}", "{\"escalationMs\":{\"low\":\"x\"}}",
                    "{\"escalationMs\":5}"}) {
                assertEquals(422, h.put(owner, SETTINGS, bad).status(), bad);
            }
            assertEquals(400, h.put(owner, SETTINGS, "nope").status());
            assertEquals("Kafe Liria 2", h.get(owner, SETTINGS).body().get("name").asText(), "invalid updates change nothing");

            assertEquals(200, h.put(h.manager("4321"), SETTINGS, "{\"tableAlertMinutes\":12}").status());
            assertEquals(403, h.get(h.arta(), SETTINGS).status());
            assertEquals(403, h.put(h.arta(), SETTINGS, "{\"name\":\"x\"}").status());
            String other = h.otherOwner();
            assertEquals(403, h.get(other, SETTINGS).status());
            assertEquals(403, h.put(other, SETTINGS, "{\"name\":\"x\"}").status());
        }
    }

    @Test
    void aThresholdChangeAppliesToOpenTasksAtOnceAndPerPriority() throws Exception {
        try (Harness h = Harness.start(hourly()); WsClient ws = WsClient.authed(h.base, VENUE, h.owner())) {
            String owner = h.owner();
            String call = h.post("/api/guest/" + token(4) + "/call", "").body().get("task").get("id").asText();
            Thread.sleep(1300);
            assertEquals("open:0", status(h, call), "an hour is nowhere near");

            Resp upd = h.put(owner, SETTINGS, "{\"escalationMs\":{\"high\":1000}}");
            assertEquals(200, upd.status());
            assertEquals(1000, upd.body().at("/escalationMs/high").asInt());
            assertEquals(3_600_000, upd.body().at("/escalationMs/medium").asInt());
            assertEquals(3_600_000, upd.body().at("/escalationDefaultsMs/high").asInt());

            // the call is already older than one threshold: it escalates at once, then again at 2 s and 3 s
            JsonNode escalated = ws.await(m -> m.path("type").asText().equals("task.upserted")
                    && m.at("/task/id").asText().equals(call) && m.at("/task/escalationLevel").asInt() >= 1);
            assertEquals("escalated", escalated.at("/task/status").asText());
            Harness.await("level 3", 6000, () -> {
                try {
                    return status(h, call).equals("escalated:3");
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
            // medium and low stay on the hour: the seeded confirm_order does not move
            assertEquals("open:0", status(h, Harness.TASK_CONFIRM_T2));

            // back to the default: a new task waits an hour again
            Resp reset = h.put(owner, SETTINGS, "{\"escalationMs\":{\"high\":null}}");
            assertEquals(3_600_000, reset.body().at("/escalationMs/high").asInt());
            String call2 = h.post("/api/guest/" + token(5) + "/call", "").body().get("task").get("id").asText();
            Thread.sleep(1500);
            assertEquals("open:0", status(h, call2));
        }
    }

    @Test
    void thresholdsSurviveARestart() throws Exception {
        try (Harness h = Harness.start(hourly())) {
            assertEquals("open:0", status(h, Harness.TASK_CONFIRM_T2));
            h.stopServer();
            h.update("update venue set escalation_medium_ms = 1000 where id = ?::uuid", VENUE);
            h.startServer(hourly());
            assertEquals(1000, h.get(h.owner(), SETTINGS).body().at("/escalationMs/medium").asInt());
            // the recovered router escalates the seeded confirm_order (medium, minutes old) with the venue's threshold
            Harness.await("seed task escalated", 6000, () -> {
                try {
                    return status(h, Harness.TASK_CONFIRM_T2).equals("escalated:3");
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            });
        }
    }

    // ---- staff code ----

    @Test
    void rotatingTheStaffCodeRetiresTheOldOne() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String path = SETTINGS + "/staff-code/rotate";
            String manager = h.manager("4321"); // signs in with the venue code, so before it is rotated
            assertEquals(403, h.post(h.arta(), path, "").status());
            assertEquals(403, h.post(h.otherOwner(), path, "").status());
            Resp r = h.post(h.owner(), path, "");
            assertEquals(200, r.status());
            String code = r.body().get("staffCode").asText();
            assertTrue(code.matches("[2-9A-HJKMNP-Z]{6}"), code);
            assertEquals(401, h.post("/api/auth/staff", staffBody("LIRIA", "1234")).status());
            assertEquals(200, h.post("/api/auth/staff", staffBody(code.toLowerCase(), "1234")).status());
            assertEquals(code, h.get(h.owner(), SETTINGS).body().get("staffCode").asText());
            // a manager may rotate too, and each rotation is audited
            String second = h.post(manager, path, "").body().get("staffCode").asText();
            assertTrue(!second.equals(code));
            assertEquals(2, h.count("select count(*) from audit_log where action = 'settings.staff_code_rotate'"));
        }
    }

    // ---- QR ----

    @Test
    void qrTokensAreListedAndRotated() throws Exception {
        try (Harness h = Harness.start(Settings.withoutEscalation())) {
            String qr = "/api/venues/" + VENUE + "/qr";
            Resp list = h.get(h.owner(), qr);
            assertEquals(200, list.status());
            assertEquals(8, list.body().size());
            assertEquals("T1", list.body().get(0).get("tableName").asText());
            assertEquals("Salla", list.body().get(0).get("area").asText());
            assertEquals("liria-t1", list.body().get(0).get("token").asText());
            assertEquals(403, h.get(h.arta(), qr).status());
            assertEquals(200, h.get(h.manager("4321"), qr).status());

            String rotate = "/api/venues/" + VENUE + "/tables/" + tableId(3) + "/qr/rotate";
            assertEquals(403, h.post(h.arta(), rotate, "").status());
            String other = h.otherOwner();
            assertEquals(403, h.post(other, rotate, "").status());
            assertEquals(403, h.get(other, qr).status());
            assertEquals(200, h.get("/api/guest/liria-t3").status());

            Resp r = h.post(h.owner(), rotate, "");
            assertEquals(200, r.status());
            String fresh = r.body().get("token").asText();
            assertTrue(fresh.matches("[0-9a-f]{32}"), fresh);
            assertEquals("T3", r.body().get("tableName").asText());
            assertEquals(404, h.get("/api/guest/liria-t3").status(), "the old token stops resolving at once");
            assertEquals(404, h.post("/api/guest/liria-t3/call", "").status());
            assertEquals(200, h.get("/api/guest/" + fresh).status());
            assertEquals(fresh, h.get(h.owner(), qr).body().get(2).get("token").asText());

            assertEquals(404, h.post(h.owner(), "/api/venues/" + VENUE + "/tables/00000000-0000-4000-8000-0000000009aa/qr/rotate", "").status());
            // another venue's table through this venue's path is not found
            assertEquals(404, h.post(h.owner(), "/api/venues/" + VENUE + "/tables/00000000-0000-4000-8000-0000000000a3/qr/rotate", "").status());
            assertEquals(1, h.count("select count(*) from audit_log where action = 'qr.rotate' and venue_id = ?::uuid", VENUE));
        }
    }
}
