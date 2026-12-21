package ks.servision.backend;

import static ks.servision.backend.Harness.ARTA;
import static ks.servision.backend.Harness.BLERIM;
import static ks.servision.backend.Harness.TASK_BILL_T5;
import static ks.servision.backend.Harness.TASK_CALL_T3;
import static ks.servision.backend.Harness.tableId;
import static ks.servision.backend.Harness.token;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import ks.servision.backend.Harness.Resp;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Staff API: done and owner overrides. */
class StaffIT {
    Harness h;

    @BeforeEach
    void start() throws Exception {
        h = Harness.start(Settings.withoutEscalation());
    }

    @AfterEach
    void stop() {
        h.close();
    }

    String accept(String task, String token) throws Exception {
        Resp r = h.post(token, "/api/tasks/" + task + "/accept", "");
        assertEquals(200, r.status());
        return r.body().get("status").asText();
    }

    @Test
    void acceptedTaskCanBeMarkedDoneByTheSameStaff() throws Exception {
        accept(TASK_CALL_T3, h.arta());
        Resp done = h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/done", "");
        assertEquals(200, done.status());
        assertEquals("done", done.body().get("status").asText());
        assertEquals(ARTA, done.body().get("doneBy").asText());
        assertEquals(ARTA, done.body().get("acceptedBy").asText());
        assertTrue(done.body().get("doneAt").textValue().endsWith("Z"));
        // a call has no effect on the table
        assertEquals("attended", h.tableState(3));
        assertEquals(List.of(), h.eventTypes(3));
        // gone from open and accepted lists, present under done
        assertEquals(2, h.get(h.owner(), "/api/venues/" + Harness.VENUE + "/tasks?status=open").body().size());
        assertEquals(1, h.get(h.owner(), "/api/venues/" + Harness.VENUE + "/tasks?status=done").body().size());
    }

    @Test
    void doneByAnotherStaffIs409() throws Exception {
        accept(TASK_CALL_T3, h.arta());
        Resp r = h.post(h.blerim(), "/api/tasks/" + TASK_CALL_T3 + "/done", "");
        assertEquals(409, r.status());
        assertEquals("accepted_by_other", r.body().get("error").asText());
        assertEquals(ARTA, r.body().get("acceptedBy").asText());
        assertEquals("accepted", r.body().get("status").asText());
        assertEquals(0, h.count("select count(*) from task where status = 'done'"));
    }

    @Test
    void doneBeforeAcceptIs409() throws Exception {
        Resp r = h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/done", "");
        assertEquals(409, r.status());
        assertEquals("not_accepted", r.body().get("error").asText());
        assertEquals("open", r.body().get("status").asText());
        assertEquals(0, h.count("select count(*) from task where status = 'done'"));
    }

    @Test
    void doneTwiceIs409() throws Exception {
        accept(TASK_CALL_T3, h.arta());
        assertEquals(200, h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/done", "").status());
        Resp again = h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/done", "");
        assertEquals(409, again.status());
        assertEquals("not_accepted", again.body().get("error").asText());
    }

    @Test
    void doneRejectsBadRequests() throws Exception {
        assertEquals(404, h.post(h.arta(), "/api/tasks/00000000-0000-4000-8000-0000000009ff/done", "").status());
        // the body is not read: who finishes the task is the session's user
        assertEquals(409, h.post(h.arta(), "/api/tasks/" + TASK_CALL_T3 + "/done", "nope").status());
    }

    @Test
    void billDoneMovesTableToNeedsClearingAndClosesTab() throws Exception {
        // a real guest flow: order, ask for the bill, waiter accepts and brings it
        assertEquals(201, h.post("/api/guest/" + token(4) + "/orders",
                GuestIT.order(GuestIT.MAKIATO, "1")).status());
        String bill = h.post("/api/guest/" + token(4) + "/bill", "").body().get("task").get("id").asText();
        assertEquals("bill_requested", h.tableState(4));
        accept(bill, h.blerim());
        Resp done = h.post(h.blerim(), "/api/tasks/" + bill + "/done", "");
        assertEquals(200, done.status());
        assertEquals("needs_clearing", h.tableState(4));
        assertEquals(List.of("order.placed", "service.bill", "staff.bill_brought", "staff.guests_left"),
                h.eventTypes(4));
        assertEquals("staff", h.strings(
                "select source from table_event where type = 'staff.guests_left'").get(0));
        assertEquals(BLERIM, h.strings(
                "select actor_user_id::text from table_event where type = 'staff.bill_brought'").get(0));
        assertEquals("closed", h.strings("select status from tab where table_id = ?::uuid", tableId(4)).get(0));
        // the QR is dead for ordering now
        assertEquals(409, h.post("/api/guest/" + token(4) + "/orders",
                GuestIT.order(GuestIT.MAKIATO, "1")).status());
    }

    @Test
    void seededBillTaskDoneMovesT5() throws Exception {
        accept(TASK_BILL_T5, h.arta());
        assertEquals(200, h.post(h.arta(), "/api/tasks/" + TASK_BILL_T5 + "/done", "").status());
        assertEquals("needs_clearing", h.tableState(5));
    }

    @Test
    void ownerOverrideSetsStateAndLogsAnEvent() throws Exception {
        Resp r = h.post(h.owner(), "/api/tables/" + tableId(7) + "/state", "{\"state\":\"free\"}");
        assertEquals(200, r.status());
        assertEquals("free", r.body().get("state").asText());
        assertEquals("T7", r.body().get("name").asText());
        assertEquals("free", h.tableState(7));
        assertEquals(List.of("staff.override"), h.eventTypes(7));
        assertEquals(Harness.DRITA, h.strings("select actor_user_id::text from table_event").get(0));
        assertEquals("needs_clearing->free", h.strings(
                "select (payload->>'from') || '->' || (payload->>'to') from table_event").get(0));

        // an override may break the diagram (free -> bill_requested), and leaving away clears previous_state
        assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(1) + "/state",
                "{\"state\":\"bill_requested\"}").status());
        assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(6) + "/state",
                "{\"state\":\"seated\"}").status());
        assertEquals("seated", h.tableState(6));
        assertEquals(0, h.count("select count(*) from table_state where previous_state is not null"));

        // same state again is a no-op without a new event
        assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(7) + "/state",
                "{\"state\":\"free\"}").status());
        assertEquals(1, h.count("select count(*) from table_event where table_id = ?::uuid", tableId(7)));
    }

    @Test
    void overrideValidatesInput() throws Exception {
        String url = "/api/tables/" + tableId(7) + "/state";
        assertEquals(422, h.post(h.owner(), url, "{\"state\":\"bogus\"}").status());
        assertEquals("invalid_state",
                h.post(h.owner(), url, "{\"state\":\"bogus\"}").body().get("error").asText());
        assertEquals(422, h.post(h.owner(), url, "{\"state\":\"away\"}").status());
        assertEquals(422, h.post(h.owner(), url, "{}").status());
        assertEquals(400, h.post(h.owner(), url, "garbage").status());
        assertEquals(404, h.post(h.owner(), "/api/tables/00000000-0000-4000-8000-0000000002ff/state",
                "{\"state\":\"free\"}").status());
        assertEquals("needs_clearing", h.tableState(7));
        assertFalse(h.eventTypes(7).contains("staff.override"));
    }

    @Test
    void overrideToFreeClosesTheTab() throws Exception {
        assertEquals(201, h.post("/api/guest/" + token(4) + "/orders",
                GuestIT.order(GuestIT.MAKIATO, "1")).status());
        assertEquals(200, h.post(h.owner(), "/api/tables/" + tableId(4) + "/state",
                "{\"state\":\"free\"}").status());
        assertEquals("closed", h.strings("select status from tab where table_id = ?::uuid", tableId(4)).get(0));
    }
}
