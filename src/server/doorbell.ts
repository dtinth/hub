/**
 * Which session stands behind each agent's name, and the calls that wake it.
 *
 * A pairing never expires. It ends when this person removes it, or when another session takes the
 * name, as after a coordinator is replaced.
 *
 * A call has no text of its own. What the agent hasn't heard yet is put together when somebody
 * takes the call, so several messages go in one call, in order. They count as heard once the session
 * has them.
 */
import { randomUUID } from "node:crypto";
import type { Place } from "../shared/agents.ts";
import { BOX_OFF_AFTER_MS, type BoxReport, type Call, type Done } from "../shared/calls.ts";
import { LISTENING_FOR_MS } from "../shared/sessions.ts";
import type { AgentView, BoxView, KeyView } from "../shared/types.ts";
import { WAKE_STATES, type WakeState, wakeStatesBefore } from "../shared/wake.ts";
import type { Db } from "./db.ts";
import { hashKey, newKey } from "./keys.ts";
import type { Secret } from "./secret.ts";
import { oneOf } from "./unknown.ts";

/** A session that has just paired is awake, so it gets this long to read before it is called. */
const JUST_PAIRED_MS = 2 * 60_000;
/** A box that took a call and said nothing for this long has lost it. */
const TAKEN_FOR_MS = 10 * 60_000;
/** How long to wait before each next try. After the last one, the call has failed. */
const TRY_AGAIN_MS = [1, 2, 5, 10, 15, 30, 30, 30].map((minutes) => minutes * 60_000);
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

/** The rows whose words a call brings. */
export interface Handed {
  messages: { id: number; updatedAt: number }[];
  outbox: string[];
}

/** A call before its text is put together. */
export type TakenCall = Omit<Call, "text"> & { agentId: number; withMod: boolean };

const CALL_COLUMNS = `RETURNING id, agent_id, session_id,
  (SELECT name FROM agents WHERE id = agent_id) AS agent,
  (SELECT place FROM agents WHERE id = agent_id) AS place,
  (SELECT token_hash IS NOT NULL FROM agents WHERE id = agent_id) AS with_mod`;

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
  readonly #onCall: () => void;

  /** `onCall` runs when a call starts to wait, before it is saved for good. */
  constructor(db: Db, options: { now: () => number; onCall: () => void }) {
    this.#db = db;
    this.#now = options.now;
    this.#onCall = options.onCall;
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
        `UPDATE agents SET place = ?1, box = ?2, session_id = ?3,
           paired_at = CASE WHEN session_id IS ?3 THEN paired_at ELSE ?4 END,
           token_hash = CASE WHEN session_id IS ?3 THEN token_hash END,
           heard_at = CASE WHEN session_id IS ?3 THEN heard_at END
         WHERE id = ?5`,
      )
      .run(place.kind, place.kind === "box" ? place.box : null, sessionId, now, id);
    this.#db
      .prepare(`UPDATE wakes SET not_before = ?, attempts = 0, problem = NULL
         WHERE agent_id = ? AND state = 'waiting'`)
      .run(now + JUST_PAIRED_MS, id);
    return { replaced: before["session_id"] !== null && before["session_id"] !== sessionId };
  }

  /** Forgets the session. The name stays on its channels, and its calls wait for the next session. */
  unpair(name: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE agents SET place = NULL, box = NULL, session_id = NULL, paired_at = NULL,
           token_hash = NULL, heard_at = NULL
         WHERE name = ? AND place IS NOT NULL`,
      )
      .run(name);
    return Number(result.changes) === 1;
  }

  // ── Sessions with the mod ───────────────────────────────────────────────────────────────────

  /** Puts a session behind a name and lets it in with its own token. Another name it had is free. */
  pairWithToken(name: string, box: string, sessionId: string, hash: string): Paired {
    this.#db
      .prepare(
        `UPDATE agents SET place = NULL, box = NULL, session_id = NULL, paired_at = NULL,
           token_hash = NULL, heard_at = NULL
         WHERE session_id = ? AND token_hash IS NOT NULL AND name <> ?`,
      )
      .run(sessionId, name);
    const paired = this.pair(name, { kind: "box", box }, sessionId);
    this.#db.prepare("UPDATE agents SET token_hash = ? WHERE name = ?").run(hash, name);
    return paired;
  }

  agentWithToken(hash: string): { id: number; name: string } | null {
    const row = this.#db.prepare("SELECT id, name FROM agents WHERE token_hash = ?").get(hash);
    return row ? { id: Number(row["id"]), name: String(row["name"]) } : null;
  }

  /** The session listens, maybe under a new ID since `/clear`. True if the page has to know. */
  noteListening(agentId: number, sessionId: string): boolean {
    const now = this.#now();
    const before = this.#db
      .prepare("SELECT session_id, heard_at FROM agents WHERE id = ?")
      .get(agentId);
    this.#db
      .prepare("UPDATE agents SET session_id = ?, heard_at = ? WHERE id = ?")
      .run(sessionId, now, agentId);
    return (time(before?.["heard_at"]) ?? 0) < now - LISTENING_FOR_MS;
  }

  /** The session has hung up, so the program on its box may start it again at once. */
  noteGone(hash: string): void {
    this.#db.prepare("UPDATE agents SET heard_at = 0 WHERE token_hash = ?").run(hash);
  }

  /**
   * Hands a session its own call. It listens by itself, so no box took one for it. A call that it
   * took and doesn't mention any more got lost on the way, and is handed out again.
   */
  takeOwnCall(agentId: number, holding: string | null, ready: boolean): TakenCall | null {
    const now = this.#now();
    const open = this.#db
      .prepare("SELECT id FROM wakes WHERE agent_id = ? AND state = 'ringing' AND taken_by IS NULL")
      .all(agentId)
      .map((row) => String(row["id"]));
    for (const id of open) {
      if (id === holding) {
        this.#db.prepare("UPDATE wakes SET changed_at = ? WHERE id = ?").run(now, id);
      } else {
        this.#waitAgain(id, now, null);
      }
    }
    if (!ready || holding !== null) return null;
    const row = this.#db
      .prepare(
        `UPDATE wakes SET state = 'ringing', problem = NULL, changed_at = ?, taken_by = NULL,
           session_id = (SELECT session_id FROM agents WHERE id = agent_id)
         WHERE ${mayBecome("ringing")} AND agent_id = ? ${CALL_COLUMNS}`,
      )
      .get(now, agentId);
    return row ? toTakenCall(row) : null;
  }

  /** Takes down how a session's own call went. False if the call has moved on. */
  noteOwnOutcome(agentId: number, done: Done): boolean {
    const row = this.#db
      .prepare(
        "SELECT 1 FROM wakes WHERE id = ? AND agent_id = ? AND state = 'ringing' AND taken_by IS NULL",
      )
      .get(done.id, agentId);
    if (!row) return false;
    if (done.result === "rung") {
      this.#noteHeard(done.id);
      this.#finish(done.id, "rung", null);
    } else {
      // The session says when it is ready again, so nothing here has to wait or give up.
      this.#waitAgain(done.id, this.#now(), done.problem);
    }
    return true;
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
    this.#onCall();
  }

  /**
   * Hands a box the calls for its own sessions, and for those in the cloud if it wakes them. A
   * session that listens by itself needs no box, and two ways to it would bring a message twice. The
   * box has to say how each one went, or it goes to whoever asks next.
   */
  takeCalls(boxId: number, box: Pick<BoxReport, "host" | "cloud">): TakenCall[] {
    const now = this.#now();
    const lost = this.#db
      .prepare("SELECT id FROM wakes WHERE state = 'ringing' AND changed_at < ?")
      .all(now - TAKEN_FOR_MS);
    for (const row of lost) this.#waitAgain(String(row["id"]), now, null);
    return this.#db
      .prepare(
        `UPDATE wakes SET state = 'ringing', changed_at = ?, attempts = attempts + 1, taken_by = ?,
           session_id = (SELECT session_id FROM agents WHERE id = agent_id)
         WHERE ${mayBecome("ringing")} AND not_before <= ? AND agent_id IN
           (SELECT id FROM agents WHERE (place = 'cloud' AND ?) OR
             (place = 'box' AND box = ? AND COALESCE(heard_at, 0) < ?))
         ${CALL_COLUMNS}`,
      )
      .all(now, boxId, now, box.cloud ? 1 : 0, box.host, now - LISTENING_FOR_MS)
      .map(toTakenCall);
  }

  /** Takes down what a call brings, for when the session has it. */
  noteHanded(id: string, handed: Handed): void {
    this.#db.prepare("UPDATE wakes SET handed = ? WHERE id = ?").run(JSON.stringify(handed), id);
  }

  /** There was nothing to bring after all. */
  drop(id: string): void {
    this.#finish(id, "read", null);
  }

  /**
   * The session has what this call brought, so the next one brings only what came later. Words that
   * changed in the meantime are news again.
   */
  #noteHeard(id: string): void {
    const row = this.#db.prepare("SELECT handed FROM wakes WHERE id = ?").get(id);
    // Only `noteHanded` writes this.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const handed = JSON.parse(String(row?.["handed"])) as Handed;
    const hear = this.#db.prepare(
      "UPDATE messages SET agent_saw = 1 WHERE id = ? AND updated_at = ?",
    );
    for (const message of handed.messages) hear.run(message.id, message.updatedAt);
    const hearOutbox = this.#db.prepare("UPDATE outbox SET agent_saw = 1 WHERE id = ?");
    // GitHub may have confirmed it since, and then the comment stands for it.
    const hearCopy = this.#db.prepare(
      `UPDATE messages SET agent_saw = 1 WHERE edited = 0 AND id =
         (SELECT m.id FROM outbox o JOIN channels c ON c.id = o.channel_id
          JOIN messages m ON m.thread_id = c.thread_id AND m.external_id = o.external_id
          WHERE o.id = ?)`,
    );
    for (const message of handed.outbox) {
      hearOutbox.run(message);
      hearCopy.run(message);
    }
  }

  /** Takes down how a call went. False if the call has moved on, so that nothing changed. */
  noteOutcome(boxId: number, done: Done): boolean {
    const now = this.#now();
    const row = this.#db
      .prepare(
        `SELECT w.attempts, w.session_id, a.session_id AS session_now
         FROM wakes w JOIN agents a ON a.id = w.agent_id
         WHERE w.id = ? AND w.state = 'ringing' AND w.taken_by = ?`,
      )
      .get(done.id, boxId);
    if (!row) return false;
    if (row["session_id"] !== row["session_now"]) {
      // Another session took the name over in the meantime, and it has heard nothing yet.
      this.#waitAgain(done.id, now, null);
      return true;
    }
    if (done.result === "rung") {
      this.#noteHeard(done.id);
      this.#finish(done.id, "rung", null);
      return true;
    }
    const delay = done.result === "later" ? TRY_AGAIN_MS[Number(row["attempts"]) - 1] : undefined;
    if (delay === undefined) this.#finish(done.id, "failed", done.problem);
    else this.#waitAgain(done.id, now + delay, done.problem);
    return true;
  }

  #finish(id: string, state: "rung" | "failed" | "read", problem: string | null): void {
    this.#db
      .prepare(
        `UPDATE wakes SET state = ?, problem = ?, changed_at = ? WHERE id = ? AND ${mayBecome(state)}`,
      )
      .run(state, problem, this.#now(), id);
  }

  /** Puts a call back, unless a newer one waits already. That one then does for both. */
  #waitAgain(id: string, notBefore: number, problem: string | null): void {
    const newer = this.#db
      .prepare(
        `SELECT 1 FROM wakes WHERE state = 'waiting'
         AND agent_id = (SELECT agent_id FROM wakes WHERE id = ?)`,
      )
      .get(id);
    if (newer) {
      this.#finish(id, "read", null);
      return;
    }
    this.#db
      .prepare(
        `UPDATE wakes SET state = 'waiting', problem = ?, not_before = ?, changed_at = ?,
           taken_by = NULL WHERE id = ? AND ${mayBecome("waiting")}`,
      )
      .run(problem, notBefore, this.#now(), id);
  }

  // ── Boxes ───────────────────────────────────────────────────────────────────────────────────

  /** Takes down what a box says about itself. True if that is news. */
  noteBox(boxId: number, report: BoxReport): boolean {
    const signedIn = report.signedIn === null ? null : report.signedIn ? 1 : 0;
    const now = this.#now();
    const said = [report.host, report.cloud ? 1 : 0, signedIn, report.signInEndsAt] as const;
    const news = this.#db
      .prepare(
        `SELECT 1 FROM keys WHERE id = ? AND NOT (host IS ? AND cloud IS ? AND signed_in IS ?
           AND sign_in_ends_at IS ? AND seen_at > ?)`,
      )
      .get(boxId, ...said, now - BOX_OFF_AFTER_MS);
    this.#db
      .prepare(
        `UPDATE keys SET host = ?, cloud = ?, signed_in = ?, sign_in_ends_at = ?, seen_at = ?
         WHERE id = ?`,
      )
      .run(...said, now, boxId);
    return news !== undefined;
  }

  boxes(): BoxView[] {
    return this.#db
      .prepare("SELECT * FROM keys WHERE kind = 'box' ORDER BY name")
      .all()
      .map(toBoxView);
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
    const id = this.addKey(kind, name, hashKey(key));
    return id === null ? null : { id, key };
  }

  /** Lets in whoever has the key with this hash. Null when the name is taken. */
  addKey(kind: KeyView["kind"], name: string, hash: string): number | null {
    const row = this.#db
      .prepare(
        `INSERT INTO keys (kind, name, hash, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (kind, name) DO NOTHING RETURNING id`,
      )
      .get(kind, name, hash, this.#now());
    return row ? Number(row["id"]) : null;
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

function toTakenCall(row: Row): TakenCall {
  return {
    id: String(row["id"]),
    agentId: Number(row["agent_id"]),
    agent: String(row["agent"]),
    place: oneOf(row["place"], ["cloud", "box"]),
    session: String(row["session_id"]),
    withMod: row["with_mod"] === 1,
  };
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
            withMod: row["token_hash"] !== null,
            heardAt: time(row["heard_at"]),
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

function toBoxView(row: Row): BoxView {
  return {
    id: Number(row["id"]),
    name: String(row["name"]),
    host: text(row["host"]),
    cloud: row["cloud"] === 1,
    signedIn: row["signed_in"] === null ? null : row["signed_in"] === 1,
    signInEndsAt: time(row["sign_in_ends_at"]),
    seenAt: time(row["seen_at"]),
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
