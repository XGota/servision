import { describe, expect, it } from "vitest";
import {
  canTransitionTask,
  IllegalTaskTransitionError,
  isTerminalTaskState,
  transitionTask,
  type TaskState,
} from "./task-state.ts";

describe("task states", () => {
  it("runs open -> accepted -> done", () => {
    let s: TaskState = "open";
    s = transitionTask(s, "accepted");
    expect(s).toBe("accepted");
    s = transitionTask(s, "done");
    expect(s).toBe("done");
  });

  it("escalates from open only", () => {
    expect(transitionTask("open", "escalated")).toBe("escalated");
    expect(() => transitionTask("accepted", "escalated")).toThrow(IllegalTaskTransitionError);
    expect(() => transitionTask("done", "escalated")).toThrow(IllegalTaskTransitionError);
  });

  it("lets an escalated task still be accepted or closed", () => {
    expect(transitionTask("escalated", "accepted")).toBe("accepted");
    expect(transitionTask("escalated", "done")).toBe("done");
  });

  it("allows repeated escalation (three steps per priority)", () => {
    let s: TaskState = "open";
    for (let i = 0; i < 3; i++) s = transitionTask(s, "escalated");
    expect(s).toBe("escalated");
  });

  it("lets the camera close an open task (staff seen)", () => {
    expect(transitionTask("open", "done")).toBe("done");
  });

  it("allows release (accepted -> open) and Not me (done -> open)", () => {
    expect(transitionTask("accepted", "open")).toBe("open");
    expect(transitionTask("done", "open")).toBe("open");
  });

  const illegal: Array<[TaskState, TaskState]> = [
    ["done", "accepted"],
    ["accepted", "accepted"],
    ["open", "open"],
    ["accepted", "escalated"],
    ["escalated", "open"],
    ["cancelled", "open"],
    ["merged", "done"],
  ];
  it.each(illegal)("%s -> %s is rejected", (from, to) => {
    expect(canTransitionTask(from, to)).toBe(false);
    expect(() => transitionTask(from, to)).toThrow(IllegalTaskTransitionError);
  });

  it("treats cancelled and merged as terminal", () => {
    expect(isTerminalTaskState("cancelled")).toBe(true);
    expect(isTerminalTaskState("merged")).toBe(true);
    expect(isTerminalTaskState("done")).toBe(false);
    expect(isTerminalTaskState("open")).toBe(false);
  });
});
