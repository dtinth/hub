/**
 * Which session stands behind each agent's name, and the calls that wake it.
 *
 * A pairing never expires. It ends when this person removes it, or when another session takes the
 * name, as after a coordinator is replaced.
 *
 * A call carries no message, only "read your channels". So several calls become one, and one call
 * too many costs an agent a look and nothing else.
 */
import { randomUUID } from "node:crypto";
import type { Place } from "../shared/agents.ts";
import type { AgentView, KeyView } from "../shared/types.ts";
import { WAKE_STATES, type WakeState, wakeStatesBefore } from "../shared/wake.ts";
import type { Db } from "./db.ts";
import { hashKey, newKey } from "./keys.ts";
import type { Secret } from "./secret.ts";
import { oneOf } from "./unknown.ts";

/** A session that has just paired is awake, so it gets this long to read before it is called. */
const JUST_PAIRED_MS = 2 * 60_000;
const READ_KEPT_MS = 7 * 24 * 60 * 60_000;
/** Writing down every use would turn each request into a write. */
const USE_NOTED_EVERY_MS = 60_000;

type Row = Record<string, unknown>;

const mayBecome = (next: WakeState) =>
  `state IN (${wakeStatesBefore(next)
    .map((state) => `'${state}'`)
    .join(", ")})`;
const time = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const text = (value: unknown) => (typeof value === "string" ? value : null);

export interface Paired {
  /** True when another session had this name until now. */
  replaced: boolean;
}

/**
 * Every method here is one or two statements without a transaction of its own, so that the store can
 * save a message, its turn and the call for it as one unit.
 */
export class Doorbell {
  readonly #db: Db;
  readonly #now: () => number;

  constructor(db: Db, now: () => number) {
    this.#db = db;
    this.#now = now;
  }

  // ── Agents ──────────────────────────────────────────────────────────────────────────────────

  /** The ID of the agent with this name, which has to be a valid one. */
  ensure(name: string): number {
    this.#db
      .prepare("INSERT INTO agents (name, created_at) VALUES (?, ?) ON CONFLICT (name) DO NOTHING")
      .run(name, this.#now());
    return Number(this.#db.prepare("SELECT id FROM agents WHERE name = ?").get(name)!["id"]);
  }

  find(name: string): number | null {
    const row = this.#db.prepare("SELECT id FROM agents WHERE name = ?").get(name);
    return row ? Number(row["id"]) : null;
  }

  /** Puts a session behind a name. The same session may pair again, which changes nothing. */
  pair(name: string, place: Place, sessionId: string): Paired {
    const id = this.ensure(name);
    const now = this.#now();
    const before = this.#db.prepare("SELECT session_id FROM agents WHERE id = ?").get(id)!;
    this.#db
      .prepare(
        `UPDATE agents SET place = ?, box = ?, session_id = ?,
           paired_at = CASE WHEN session_id IS ? THEN paired_at ELSE ? END
         WHERE id = ?`,
      )
      .run(place.kind, place.kind === "box" ? place.box : null, sessionId, sessionId, now, id);
    this.#db
      .prepare("UPDATE wakes SET not_before = ? WHERE agent_id = ? AND state = 'waiting'")
      .run(now + JUST_PAIRED_MS, id);
    return { replaced: before["session_id"] !== null && before["session_id"] !== sessionId };
  }

  /** Forgets the session. The name stays on its channels, and its calls wait for the next session. */
  unpair(name: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE agents SET place = NULL, box = NULL, session_id = NULL, paired_at = NULL
         WHERE name = ? AND place IS NOT NULL`,
      )
      .run(name);
    return Number(result.changes) === 1;
  }

  // ── Calls ───────────────────────────────────────────────────────────────────────────────────

  /** Calls the agent of a channel, if it has one. A call that is still waiting covers this one too. */
  ring(channelId: string): void {
    const row = this.#db.prepare("SELECT agent_id FROM channels WHERE id = ?").get(channelId);
    if (row && row["agent_id"] !== null) this.ringAgent(Number(row["agent_id"]));
  }

  ringAgent(agentId: number): void {
    const now = this.#now();
    this.#db
      .prepare(
        `INSERT INTO wakes (id, agent_id, state, created_at, changed_at, not_before)
         VALUES (?, ?, 'waiting', ?, ?, ?)
         ON CONFLICT (agent_id) WHERE state = 'waiting'
         DO UPDATE SET not_before = excluded.not_before, attempts = 0, problem = NULL`,
      )
      .run(randomUUID(), agentId, now, now, now);
  }

  /** The agent has read its channels, so nobody has to call it any more. */
  noteRead(agentId: number): void {
    const now = this.#now();
    this.#db.prepare("UPDATE agents SET read_at = ? WHERE id = ?").run(now, agentId);
    this.#db
      .prepare(
        `UPDATE wakes SET state = 'read', problem = NULL, changed_at = ?
         WHERE agent_id = ? AND ${mayBecome("read")}`,
      )
      .run(now, agentId);
  }

  tidy(): void {
    this.#db
      .prepare("DELETE FROM wakes WHERE state = 'read' AND changed_at < ?")
      .run(this.#now() - READ_KEPT_MS);
  }

  agents(): AgentView[] {
    return this.#db
      .prepare(
        `SELECT a.*, w.state, w.changed_at, w.problem FROM agents a
         LEFT JOIN wakes w ON w.id =
           (SELECT id FROM wakes WHERE agent_id = a.id ORDER BY created_at DESC, rowid DESC LIMIT 1)
         WHERE a.place IS NOT NULL OR a.id IN (SELECT agent_id FROM channels)
         ORDER BY a.name`,
      )
      .all()
      .map(toAgentView);
  }

  // ── Keys ────────────────────────────────────────────────────────────────────────────────────

  /** Makes a key, or returns null when the name is taken. Nobody can read the key again later. */
  createKey(kind: KeyView["kind"], name: string): { id: number; key: Secret } | null {
    const key = newKey();
    const row = this.#db
      .prepare(
        `INSERT INTO keys (kind, name, hash, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (kind, name) DO NOTHING RETURNING id`,
      )
      .get(kind, name, hashKey(key), this.#now());
    return row ? { id: Number(row["id"]), key } : null;
  }

  /** The key's entry, if it is one of this kind that hasn't been removed. */
  openKey(kind: KeyView["kind"], key: Secret): KeyView | null {
    const row = this.#db
      .prepare("SELECT * FROM keys WHERE kind = ? AND hash = ?")
      .get(kind, hashKey(key));
    if (!row) return null;
    const now = this.#now();
    if (now - (time(row["last_used_at"]) ?? 0) >= USE_NOTED_EVERY_MS) {
      this.#db.prepare("UPDATE keys SET last_used_at = ? WHERE id = ?").run(now, Number(row["id"]));
    }
    return toKeyView(row);
  }

  removeKey(id: number): boolean {
    return Number(this.#db.prepare("DELETE FROM keys WHERE id = ?").run(id).changes) === 1;
  }

  keys(): KeyView[] {
    return this.#db.prepare("SELECT * FROM keys ORDER BY kind, name").all().map(toKeyView);
  }
}

function toAgentView(row: Row): AgentView {
  return {
    name: String(row["name"]),
    paired:
      row["place"] === null
        ? null
        : {
            place: oneOf(row["place"], ["cloud", "box"]),
            box: text(row["box"]),
            at: Number(row["paired_at"]),
          },
    wake:
      row["state"] === null
        ? null
        : {
            state: oneOf(row["state"], WAKE_STATES),
            at: Number(row["changed_at"]),
            problem: text(row["problem"]),
          },
    readAt: time(row["read_at"]),
  };
}

function toKeyView(row: Row): KeyView {
  return {
    id: Number(row["id"]),
    kind: oneOf(row["kind"], ["connector", "box"]),
    name: String(row["name"]),
    createdAt: Number(row["created_at"]),
    lastUsedAt: time(row["last_used_at"]),
  };
}
