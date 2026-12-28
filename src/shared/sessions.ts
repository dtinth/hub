/** What the hub and the mod inside a session say to each other, and how something pairs by code. */
import type { Done } from "./calls.ts";

/** What asks to be paired: a session with the mod, or the program for a box. */
export interface PairingRequest {
  kind: "session" | "box";
  /** The computer's name, as `hostname` prints it. */
  box: string;
  /** For a session: its ID, and the folder it works in. */
  session: string | null;
  folder: string | null;
}

/** The code is for a person to read. The token becomes the way in once that person has approved. */
export interface PairingOffer {
  code: string;
  token: string;
}

/** What a session says with every question. */
export interface SessionReport {
  session: string;
  /** The name it knows itself by, so that the hub speaks up as soon as that is news. */
  agent: string | null;
  /** False while Claude Code takes no message from the mod, as after the user stopped a turn. */
  ready: boolean;
  /** The call whose message waits for Claude to finish its turn. */
  holding: string | null;
  done: Done | null;
}

export type SessionAnswer =
  /** Nobody has approved the code yet. */
  | { state: "asking" }
  /** Another process asks for the same session, and only one of them gets its messages. */
  | { state: "elsewhere" }
  | { state: "paired"; agent: string; call: { id: string; text: string } | null };

/** The hub holds a question open for this long. The mod's own limit for a request is 30 seconds. */
export const HOLD_MS = 20_000;
/** A session that has said nothing for this long isn't listening any more. */
export const LISTENING_FOR_MS = 60_000;
export const CODE_FOR_MS = 10 * 60_000;

/** Without letters and digits that look alike. */
export const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 6;

/** Reads a code the way people type it. Null if it can't be one. */
export function readCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[\s-]/g, "");
  return new RegExp(`^[${CODE_LETTERS}]{${CODE_LENGTH}}$`).test(code) ? code : null;
}
