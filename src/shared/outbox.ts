/**
 * The life of a message that somebody wrote in the hub, until it is a comment on GitHub.
 *
 * This table is the only place that says which step may follow which. The store asks it before
 * every change, and docs/states.md draws it.
 */
export const OUTBOX_MOVES = {
  queued: ["sending"],
  /** Back to `queued` only when claw says that it posted nothing, because it wants a new pass. */
  sending: ["sent", "unsure", "failed", "queued"],
  unsure: ["sent", "unsure", "queued"],
  failed: ["queued"],
  /** An event can match the wrong one of two messages with the same text. GitHub's answer corrects it. */
  sent: ["unsure"],
} as const satisfies Record<string, readonly string[]>;

export type OutboxState = keyof typeof OUTBOX_MOVES;

export const OUTBOX_STATES = [
  "queued",
  "sending",
  "unsure",
  "failed",
  "sent",
] as const satisfies OutboxState[];

/** Dropping a message is safe only while GitHub isn't being asked to take it. */
export const DISCARDABLE = ["queued", "unsure", "failed"] as const satisfies OutboxState[];

export function statesBefore(next: OutboxState): OutboxState[] {
  return OUTBOX_STATES.filter((state) =>
    (OUTBOX_MOVES[state] as readonly OutboxState[]).includes(next),
  );
}
