/**
 * Task lifecycle.
 *
 * open -> accepted -> done, plus escalated (reached from open when nobody accepts in time),
 * which can escalate again (three steps per priority), be accepted or be closed. The diagram's terminal cancelled and merged states
 * are included. Release/hand-over (accepted -> open) and "Not me" (done -> open) are legal returns to open.
 */

export const TASK_STATES = ["open", "accepted", "done", "escalated", "cancelled", "merged"] as const;
export type TaskState = (typeof TASK_STATES)[number];

export class IllegalTaskTransitionError extends Error {
  readonly from: TaskState;
  readonly to: TaskState;
  constructor(from: TaskState, to: TaskState) {
    super(`Illegal task transition: ${from} -> ${to}`);
    this.from = from;
    this.to = to;
    this.name = "IllegalTaskTransitionError";
  }
}

const TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  open: ["accepted", "escalated", "done", "cancelled", "merged"],
  escalated: ["escalated", "accepted", "done", "cancelled", "merged"],
  accepted: ["done", "open"],
  done: ["open"],
  cancelled: [],
  merged: [],
};

export function canTransitionTask(from: TaskState, to: TaskState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Returns `to` if `from -> to` is legal, otherwise throws IllegalTaskTransitionError. */
export function transitionTask(from: TaskState, to: TaskState): TaskState {
  if (!canTransitionTask(from, to)) throw new IllegalTaskTransitionError(from, to);
  return to;
}

export function isTerminalTaskState(state: TaskState): boolean {
  return TRANSITIONS[state].length === 0;
}
