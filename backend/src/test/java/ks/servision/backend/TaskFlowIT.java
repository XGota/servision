package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.VENUE;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** greet and clear tasks and their table moves and UUIDv7 event ids. */
class TaskFlowIT {
    Harness h;

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
    }

    @AfterEach
    void stop() {
        h.close();
    }

    List<String> taskTypes(int table) throws Exception {
        return h.strings("select type || ':' || priority || ':' || status from task where table_id = ?::uuid"
                + " and created_at > now() - interval '1 hour' order by created_at, type", tableId(table));
    }

    String taskId(int table, String type) throws Exception {
        return h.strings("select id::text from task where table_id = ?::uuid and type = ? order by created_at desc limit 1",
                tableId(table), type).get(0);
    }

    void run(String token, String task) throws Exception {
        assertEquals(200, h.post(token, "/api/tasks/" + task + "/accept", "").status());
        assertEquals(200, h.post(token, "/api/tasks/" + task + "/done", "").status());
    }

    @Test
    void theFirstGuestActionOnAFreeTableAsksForAGreeting() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(1) + "/call", "").status());
        assertEquals("seated", h.tableState(1));
        assertEquals(List.of("call:high:open", "greet:medium:open"), taskTypes(1));
        // later actions do not greet again
        assertEquals(201, h.post("/api/guest/" + token(1) + "/call", "").status());
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'greet'", tableId(1)));

        // an order or a bill on a free table greets as well; an occupied table (T3 attended) does not
        assertEquals(201, h.post("/api/guest/" + token(8) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'greet'", tableId(8)));
        assertEquals(201, h.post("/api/guest/" + token(3) + "/bill", "").status());
        assertEquals(0, h.count("select count(*) from task where table_id = ?::uuid and type = 'greet'", tableId(3)));
    }

    @Test
    void greetDoneMovesSeatedToAttendedButLeavesLaterStates() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(1) + "/call", "").status());
        run(h.arta(), taskId(1, "greet"));
        assertEquals("attended", h.tableState(1));
        assertEquals(List.of("table.seated", "service.call", "staff.greeted"), h.eventTypes(1));
        assertEquals(ARTA, h.strings("select actor_user_id::text from table_event where type = 'staff.greeted'").get(0));

        // greeted late, after the guests already ordered: the table stays ordered
        assertEquals(201, h.post("/api/guest/" + token(8) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
        run(h.arta(), taskId(8, "greet"));
        assertEquals("ordered", h.tableState(8));
        assertEquals(0, h.count("select count(*) from table_event where table_id = ?::uuid and type = 'staff.greeted'", tableId(8)));
    }

    @Test
    void billDoneAsksForClearingAndClearDoneFreesTheTable() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(4) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
        String bill = h.post("/api/guest/" + token(4) + "/bill", "").body().get("task").get("id").asText();
        run(h.blerim(), bill);
        assertEquals("needs_clearing", h.tableState(4));
        assertEquals(1, h.count("select count(*) from task where table_id = ?::uuid and type = 'clear' and priority = 'low'"
                + " and status = 'open'", tableId(4)));
        JsonNode open = h.get(h.owner(), "/api/venues/" + VENUE + "/tasks?status=open").body();
        assertTrue(open.toString().contains("\"type\":\"clear\""));

        String clear = taskId(4, "clear");
        assertEquals(200, h.post(h.arta(), "/api/tasks/" + clear + "/accept", "").status());
        // still needs clearing until the waiter says it is done
        assertEquals("needs_clearing", h.tableState(4));
        assertEquals(200, h.post(h.arta(), "/api/tasks/" + clear + "/done", "").status());
        assertEquals("free", h.tableState(4));
        assertEquals(List.of("order.placed", "service.bill", "staff.bill_brought", "staff.guests_left", "staff.cleared"),
                h.eventTypes(4).stream().filter(t -> !t.equals("table.state_inferred")).toList());
        // free again: the next guest seats it and is greeted
        assertEquals(201, h.post("/api/guest/" + token(4) + "/call", "").status());
        assertEquals("seated", h.tableState(4));
    }

    @Test
    void aClearTaskOfAnEarlierStopDoesNotFreeATableThatNeedsClearingAgain() throws Exception {
        // T7 has needs_clearing since a few minutes; this clear task is from long before that
        h.update("insert into task (id, venue_id, table_id, type, priority, status, created_at, accepted_by, accepted_at)"
                + " values ('00000000-0000-4000-8000-000000000f01', ?::uuid, ?::uuid, 'clear', 'low', 'accepted',"
                + " now() - interval '2 hours', ?::uuid, now())", VENUE, tableId(7), ARTA);
        assertEquals(200, h.post(h.arta(), "/api/tasks/00000000-0000-4000-8000-000000000f01/done", "").status());
        assertEquals("needs_clearing", h.tableState(7));
        assertEquals(0, h.count("select count(*) from table_event where type = 'staff.cleared'"));
    }

    @Test
    void tableEventsGetUuidV7IdsInTheOrderTheyWereWritten() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(1) + "/orders", GuestIT.order(GuestIT.MAKIATO, "1")).status());
        run(h.arta(), taskId(1, "greet"));
        assertEquals(0, h.count("select count(*) from table_event where substr(id::text, 15, 1) <> '7'"));
        assertEquals(h.strings("select type from table_event order by id"),
                h.strings("select type from table_event order by occurred_at, ctid"));
        assertTrue(h.count("select count(*) from table_event") >= 2);
    }
}
