/** What the hub and the program on each box say to each other. */
import type { Place } from "./agents.ts";

/** A call to pass on to one session. The program words it, so the hub can't put words in there. */
export interface Call {
  id: string;
  agent: string;
  place: Place["kind"];
  session: string;
}

/**
 * How a call went.
 *
 * - `rung`: the session has it. `session` is set when Claude went on in a copy with another ID.
 * - `later`: not now, but it may work later.
 * - `failed`: it won't work until somebody changes something.
 */
export type Outcome =
  | { result: "rung"; session?: string }
  | { result: "later" | "failed"; problem: string };

/** What a box says about itself with every question. */
export interface BoxReport {
  /** The computer's name, as `hostname` prints it. Sessions on the box give the same one. */
  host: string;
  /** Whether this box also wakes the sessions in the cloud. */
  cloud: boolean;
  /** Whether Claude Code is signed in there, or null when that can't be told. */
  signedIn: boolean | null;
  /** When that sign-in ends, if Claude Code knows. */
  signInEndsAt: number | null;
  /** False to report without taking calls, as before the program stops. */
  wantsCalls: boolean;
  done: Done[];
}
export type Done = { id: string } & Outcome;

export interface BoxAnswer {
  calls: Call[];
  /** Where the signal for new calls comes from. Null without a Sockudo. */
  sockudo: { key: string; url: string; channel: string } | null;
}

/** The program asks this often, whatever the signal does. */
export const ASK_EVERY_MS = 60_000;
/** A box that has kept quiet for this long is off. */
export const BOX_OFF_AFTER_MS = 3 * ASK_EVERY_MS + 30_000;
