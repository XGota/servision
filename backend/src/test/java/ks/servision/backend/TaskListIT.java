package ks.servision.backend;

import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.tableId;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.List;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** GET /tasks is bounded: limit (default 200, at most 500), and before/since over createdAt to page finished tasks. */
class TaskListIT {
    Harness h;
    String tasks = "/api/venues/" + VENUE + "/tasks";

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
        // 600 finished tasks, one per minute, newest first by minute number
        h.update("insert into task (id, venue_id, table_id, type, priority, status, created_at, done_at)"
                + " select gen_random_uuid(), ?::uuid, ?::uuid, 'call', 'low', 'done',"
                + " timestamptz '2026-01-01 00:00:00+00' + n * interval '1 minute', now() from generate_series(1, 600) n",
                VENUE, tableId(3));
        h.update("insert into task (id, venue_id, table_id, type, priority, status, created_at)"
                + " select gen_random_uuid(), ?::uuid, ?::uuid, 'call', 'low', 'cancelled',"
                + " timestamptz '2025-01-01 00:00:00+00' + n * interval '1 minute' from generate_series(1, 10) n",
                VENUE, tableId(3));
    }

    @AfterEach
    void stop() {
        h.close();
    }

    @Test
    void finishedListsDefaultTo200AndCapAt500() throws Exception {
        Resp def = h.get(h.owner(), tasks + "?status=done,cancelled");
        assertEquals(200, def.status());
        assertEquals(200, def.body().size());
        assertEquals(500, h.get(h.owner(), tasks + "?status=done,cancelled&limit=100000").body().size());
        assertEquals(1, h.get(h.owner(), tasks + "?status=done&limit=0").body().size());
        assertEquals(3, h.get(h.owner(), tasks + "?status=done&limit=3").body().size());
        assertEquals(400, h.get(h.owner(), tasks + "?status=done&limit=many").status());
        assertEquals("invalid_limit", h.get(h.owner(), tasks + "?status=done&limit=many").body().get("error").asText());
    }

    @Test
    void finishedTasksArePagedNewestFirstWithBefore() throws Exception {
        List<String> seen = new ArrayList<>();
        String before = null;
        for (int page = 0; page < 10; page++) {
            Resp r = h.get(h.owner(), tasks + "?status=done,cancelled&limit=100" + (before == null ? "" : "&before=" + before));
            assertEquals(200, r.status());
            if (r.body().isEmpty()) break;
            String prev = null;
            for (JsonNode t : r.body()) {
                String createdAt = t.get("createdAt").asText();
                if (prev != null) assertTrue(java.time.Instant.parse(createdAt).isBefore(java.time.Instant.parse(prev)));
                prev = createdAt;
                seen.add(t.get("id").asText());
            }
            before = prev;
        }
        assertEquals(610, seen.size());
        assertEquals(610, seen.stream().distinct().count());
    }

    @Test
    void tasksSharingACreatedAtAreNeitherSkippedNorRepeatedAcrossPages() throws Exception {
        h.update("delete from task");
        // 7 tasks, 3 distinct instants, groups of equal created_at that a page boundary will cut
        h.update("insert into task (id, venue_id, table_id, type, priority, status, created_at, done_at)"
                + " select gen_random_uuid(), ?::uuid, ?::uuid, 'call', 'low', 'done',"
                + " timestamptz '2026-03-01 12:00:00+00' + (n / 3) * interval '1 minute', now() from generate_series(0, 6) n",
                VENUE, tableId(3));
        List<String> seen = new ArrayList<>();
        String before = null;
        String beforeId = null;
        for (int page = 0; page < 10; page++) {
            Resp r = h.get(h.owner(), tasks + "?status=done&limit=2"
                    + (before == null ? "" : "&before=" + before + "&beforeId=" + beforeId));
            assertEquals(200, r.status());
            if (r.body().isEmpty()) break;
            for (JsonNode t : r.body()) {
                seen.add(t.get("id").asText());
                before = t.get("createdAt").asText();
                beforeId = t.get("id").asText();
            }
        }
        assertEquals(7, seen.size());
        assertEquals(7, seen.stream().distinct().count());
        assertEquals("invalid_cursor", h.get(h.owner(), tasks + "?status=done&beforeId=x").body().get("error").asText());
    }

    @Test
    void sinceBoundsTheListFromBelow() throws Exception {
        // minutes 1..600 from 2026-01-01T00:00Z: from minute 591 on there are ten
        Resp r = h.get(h.owner(), tasks + "?status=done&since=2026-01-01T09:51:00Z");
        assertEquals(10, r.body().size());
        assertEquals(0, h.get(h.owner(), tasks + "?status=done&since=2027-01-01T00:00:00Z").body().size());
        assertEquals(400, h.get(h.owner(), tasks + "?status=done&since=yesterday").status());
        assertEquals("invalid_cursor", h.get(h.owner(), tasks + "?status=done&before=x").body().get("error").asText());
    }

    @Test
    void theBoardKeepsItsOrderAndShape() throws Exception {
        Resp open = h.get(h.owner(), tasks);
        assertEquals(200, open.status());
        assertEquals(3, open.body().size()); // the seeded open tasks, as before
        assertEquals("high", open.body().get(0).get("priority").asText());
        assertEquals(400, h.get(h.owner(), tasks + "?status=bogus").status());
    }
}
