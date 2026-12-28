/**
 * Pairing by code. Something on one of this person's computers asks, shows a short code, and gets in
 * once this person has approved that code on the page.
 *
 * Anyone can ask, so a question alone does nothing and shows up nowhere. Only somebody who is signed
 * in can look a code up, and it ends after ten minutes. The way in that it opens never ends.
 */
import { randomInt } from "node:crypto";
import { isBoxName, isSessionId } from "../shared/agents.ts";
import {
  CODE_FOR_MS,
  CODE_LENGTH,
  CODE_LETTERS,
  type PairingRequest,
  type SessionReport,
} from "../shared/sessions.ts";
import type { PairingView } from "../shared/types.ts";
import { readDone } from "./box.ts";
import type { Db } from "./db.ts";
import { hashKey, newKey } from "./keys.ts";
import type { Secret } from "./secret.ts";
import { isObject, oneOf, stringOr } from "./unknown.ts";

/** Strangers could ask too, and they shouldn't be able to fill the file. */
const MOST_OPEN = 200;
const FOLDER_LENGTH = 200;

export interface Pairing extends PairingView {
  hash: string;
  session: string | null;
}

export class Pairings {
  readonly #db: Db;
  readonly #now: () => number;

  constructor(db: Db, now: () => number) {
    this.#db = db;
    this.#now = now;
  }

  /** Null when too many wait already. */
  ask(request: PairingRequest): { code: string; token: Secret } | null {
    const now = this.#now();
    this.#db.prepare("DELETE FROM pairings WHERE created_at <= ?").run(now - CODE_FOR_MS);
    const open = this.#db.prepare("SELECT COUNT(*) AS n FROM pairings").get();
    if (Number(open?.["n"]) >= MOST_OPEN) return null;
    const token = newKey();
    const code = Array.from(
      { length: CODE_LENGTH },
      () => CODE_LETTERS[randomInt(CODE_LETTERS.length)],
    ).join("");
    this.#db
      .prepare(
        `INSERT INTO pairings (code, kind, hash, box, session_id, folder, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(code, request.kind, hashKey(token), request.box, request.session, request.folder, now);
    return { code, token };
  }

  find(code: string): Pairing | null {
    return this.#find("code", code);
  }

  /** Whether this token waits for somebody to approve its code. */
  isOpen(hash: string): boolean {
    return this.#find("hash", hash) !== null;
  }

  /** A code works once. */
  close(code: string): void {
    this.#db.prepare("DELETE FROM pairings WHERE code = ?").run(code);
  }

  #find(column: "code" | "hash", value: string): Pairing | null {
    const row = this.#db
      .prepare(`SELECT * FROM pairings WHERE ${column} = ? AND created_at > ?`)
      .get(value, this.#now() - CODE_FOR_MS);
    if (!row) return null;
    return {
      code: String(row["code"]),
      kind: oneOf(row["kind"], ["session", "box"]),
      hash: String(row["hash"]),
      box: String(row["box"]),
      session: row["session_id"] === null ? null : String(row["session_id"]),
      folder: row["folder"] === null ? null : String(row["folder"]),
      askedAt: Number(row["created_at"]),
    };
  }
}

export function readPairingRequest(value: unknown): PairingRequest | null {
  if (!isObject(value)) return null;
  const box = stringOr(value["box"]);
  if (!isBoxName(box)) return null;
  if (value["kind"] === "box") return { kind: "box", box, session: null, folder: null };
  const session = stringOr(value["session"]);
  if (value["kind"] !== "session" || !isSessionId("box", session)) return null;
  // Only for this person to recognize, so odd characters have no business in it.
  const folder = stringOr(value["folder"]).replace(/\p{C}/gu, "").slice(0, FOLDER_LENGTH);
  return { kind: "session", box, session, folder: folder || null };
}

export function readSessionReport(value: unknown): SessionReport | null {
  if (!isObject(value)) return null;
  const session = stringOr(value["session"]);
  if (!isSessionId("box", session)) return null;
  return {
    session,
    agent: stringOr(value["agent"]) || null,
    ready: value["ready"] !== false,
    holding: stringOr(value["holding"]) || null,
    done: readDone(value["done"])[0] ?? null,
  };
}
