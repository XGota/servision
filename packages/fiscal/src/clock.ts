/** Injected time source: returns epoch milliseconds. Logic never calls Date.now() itself. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();
