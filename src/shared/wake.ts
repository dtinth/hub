/**
 * The life of a wake-up call to an agent, from this person's message until the agent has read it.
 *
 * Like the outbox, this table is the only place that says which step may follow which, and
 * docs/states.md draws it.
 */
export const WAKE_MOVES = {
  waiting: ["ringing", "read"],
  /** Back to `waiting` when it may work later, or when whoever took it never came back. */
  ringing: ["rung", "waiting", "failed", "read"],
  rung: ["read"],
  /** Calling again is a new call, so nothing leads back from here. */
  failed: ["read"],
  read: [],
} as const satisfies Record<string, readonly string[]>;

export type WakeState = keyof typeof WAKE_MOVES;

export const WAKE_STATES = [
  "waiting",
  "ringing",
  "rung",
  "failed",
  "read",
] as const satisfies WakeState[];

export function wakeStatesBefore(next: WakeState): WakeState[] {
  return WAKE_STATES.filter((state) => (WAKE_MOVES[state] as readonly WakeState[]).includes(next));
}
