/**
 * Everything the hub remembers, and the rules for it.
 *
 * It knows threads on GitHub and on dev-null.sh, and treats their messages alike.
 *
 * The same comment can arrive three ways: forwarded by claw (more than once, and late), fetched
 * from GitHub, and as GitHub's answer when the hub posts it. All three end in `receive` or
 * `settle`, which decide what is new, so nothing is shown twice and no agent is called twice.
 */
import { randomUUID } from "node:crypto";
import { excerpt, mentions, sameText } from "../shared/text.ts";
import { DISCARDABLE, OUTBOX_STATES, type OutboxState, statesBefore } from "../shared/outbox.ts";
import type {
  AuthorKind,
  ChannelSummary,
  ChannelView,
  MessageView,
  OtherThread,
  OutboxView,
  StateView,
  ThreadView,
  Turn,
} from "../shared/types.ts";
import type { Place } from "../shared/agents.ts";
import type { BoxReport } from "../shared/calls.ts";
import type { SessionReport } from "../shared/sessions.ts";
import { type Source, threadKey, type ThreadRef } from "../shared/threads.ts";
import { passForFile } from "./claw.ts";
import { type Db, transaction } from "./db.ts";
import { Pairings } from "./pairings.ts";
import { Doorbell, type Handed, type Paired, type TakenCall } from "./doorbell.ts";
import { Secret } from "./secret.ts";
import { oneOf } from "./unknown.ts";

export type ThreadInfo = ThreadView & {
  /** GitHub tells the two apart in its own addresses. */
  kind: "issue" | "pull" | null;
  /** GitHub's own "last changed" time, so that late news can't undo newer news. */
  updatedAt: number;
};

export interface IncomingMessage {
  /** The comment's or commit's ID, or `body` for the text of the issue itself. */
  externalId: string;
  author: string;
  authorKind: AuthorKind;
  body: string;
  /** Pictures that aren't part of the text. */
  images?: string[];
  url: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * How the hub learned about a message. `fetched` came straight from GitHub, so it is the current
 * text. With `edited`, `editor` is who changed it.
 */
export type Occasion =
  | { type: "created" }
  | { type: "edited"; editor: { login: string; kind: AuthorKind } }
  | { type: "fetched" };

export interface Received {
  /**
   * - `no_channel`: only noted under "Other activity".
   * - `new`, `updated`: stored.
   * - `own`: a message that the hub posted itself, coming back.
   * - `duplicate`, `stale`: known already, or older than what is known.
   */
  change: "no_channel" | "new" | "updated" | "own" | "duplicate" | "stale";
  /** True when this person has just said something that the agent should react to. */
  callsAgent: boolean;
}

export interface OutboxRow extends Omit<OutboxView, "state"> {
  state: OutboxState;
  channelId: string;
  attemptedAt: number | null;
  /** On dev-null.sh, the commit that an answer goes under. */
  replyTo: string | null;
}

export type ChannelTarget = ThreadRef & {
  id: string;
  threadId: number;
  syncedAt: number | null;
  readUpTo: number;
};

/** One line of a conversation, as an agent gets to see it. */
export interface AgentLine {
  author: string;
  fromMe: boolean;
  body: string;
  at: number;
  /** From this person, and either never shown to the agent or not answered since. */
  isNew: boolean;
}

/** A channel, as its agent gets to see it: this person's words and the agents', and nobody else's. */
export interface AgentChannel {
  id: string;
  source: Source;
  url: string;
  done: boolean;
  lines: AgentLine[];
  /** How many earlier lines were left out. */
  earlier: number;
  /** Whether the agent can answer through the hub. */
  canAnswer: boolean;
  /** How many comments were left out because others wrote them, or may have changed them. */
  hidden: number;
}

/** A call with what it brings, which is never empty. */
export type LoadedCall = TakenCall & { news: AgentChannel[] };

/** Who writes a message through the hub. */
export interface Sender {
  kind: "me" | "agent";
  name: string;
}

type Row = Record<string, unknown>;

const inList = (states: readonly OutboxState[]) => `(${states.map((s) => `'${s}'`).join(", ")})`;
/** The SQL condition that lets a message into a state only from the states before it. */
const mayBecome = (next: OutboxState) => `state IN ${inList(statesBefore(next))}`;

/** Clocks differ a little, and GitHub drops the milliseconds. */
const CLOCK_SLACK_MS = 2 * 60_000;
const MESSAGES_SHOWN = 300;
const OTHER_SHOWN = 50;
const SAME_ANSWER_MS = 10 * 60_000;
/** What an agent gets to see from before the news, to know what it is about. */
const CONTEXT_LINES = 6;
const OTHER_KEPT_MS = 30 * 24 * 60 * 60_000;
const SENT_KEPT_MS = 30 * 24 * 60 * 60_000;

const SELECT_TARGET = `SELECT c.id, c.thread_id, c.read_upto, t.source, t.key, t.repo, t.number, t.synced_at
  FROM channels c JOIN threads t ON t.id = c.thread_id`;

const text = (value: unknown) => (typeof value === "string" ? value : null);
const time = (value: unknown) => (value === null || value === undefined ? null : Number(value));
/** GitHub's times have whole seconds, so the hub's own are cut to match before comparing. */
const wholeSecond = (ms: number) => Math.floor(ms / 1000) * 1000;

export class Store {
  readonly doorbell: Doorbell;
  readonly pairings: Pairings;
  readonly #db: Db;
  readonly #me: string;
  readonly #now: () => number;

  constructor(db: Db, options: { me: string; now?: () => number; onCall?: () => void }) {
    this.#db = db;
    this.#me = options.me;
    this.#now = options.now ?? Date.now;
    this.pairings = new Pairings(db, this.#now);
    this.doorbell = new Doorbell(db, { now: this.#now, onCall: options.onCall ?? (() => {}) });
  }

  // ── What arrives ────────────────────────────────────────────────────────────────────────────

  /** Takes in one message, with what the event said about its issue. */
  receive(thread: ThreadInfo, message: IncomingMessage, occasion: Occasion): Received {
    return transaction(this.#db, () => {
      const threadId = this.#saveThread(thread);
      return this.#receiveIn(threadId, message, occasion);
    });
  }

  /**
   * Takes in one commit of dev-null.sh. `path` is the commits above it and the commit itself, the
   * topmost first. A channel can start at any of them, also below another one, and then the nearest
   * one gets the message. A commit outside every channel leaves nothing behind.
   */
  receiveCommit(
    path: string[],
    message: IncomingMessage,
    occasion: "created" | "fetched",
  ): Received {
    return transaction(this.#db, () => {
      const rows = this.#db
        .prepare(
          `SELECT t.id, t.key FROM threads t JOIN channels c ON c.thread_id = t.id
           WHERE t.source = 'devnull' AND t.key IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(path));
      const nearest = rows
        .toSorted((a, b) => path.indexOf(String(a["key"])) - path.indexOf(String(b["key"])))
        .at(-1);
      if (!nearest) return { change: "no_channel", callsAgent: false };
      return this.#receiveIn(Number(nearest["id"]), message, { type: occasion });
    });
  }

  #receiveIn(threadId: number, message: IncomingMessage, occasion: Occasion): Received {
    const channel = this.#channelOfThread(threadId);
    // A fetch replays history, so it isn't activity unless the message turns out to be new.
    if (occasion.type !== "fetched") this.#noteActivity(threadId, message);
    if (!channel) return { change: "no_channel", callsAgent: false };
    const known = this.#db
      .prepare("SELECT * FROM messages WHERE thread_id = ? AND external_id = ?")
      .get(threadId, message.externalId);
    const received = known
      ? this.#receiveKnown(channel, known, message, occasion)
      : this.#receiveNew(channel, threadId, message, occasion);
    if (received.callsAgent) this.doorbell.ring(String(channel["id"]));
    return received;
  }

  #receiveNew(
    channel: Row,
    threadId: number,
    message: IncomingMessage,
    occasion: Occasion,
  ): Received {
    const waiting = this.#findUnconfirmed(channel, message);
    this.#insertMessage(threadId, message);
    this.#noteActivity(threadId, message);
    // The first event to arrive can be somebody else's edit. Then the words are theirs.
    const foreign = foreignEditor(message, occasion);
    if (foreign !== null) {
      this.#db
        .prepare(
          "UPDATE messages SET edited = 1, edited_by = ? WHERE thread_id = ? AND external_id = ?",
        )
        .run(foreign, threadId, message.externalId);
      return { change: "new", callsAgent: false };
    }
    // GitHub's answer to a fetch doesn't say who edited a comment. An issue's own time changes with
    // every comment, so for its text there is no telling.
    if (
      occasion.type === "fetched" &&
      message.externalId !== "body" &&
      message.updatedAt > message.createdAt
    ) {
      this.#db
        .prepare("UPDATE messages SET editor_known = 0 WHERE thread_id = ? AND external_id = ?")
        .run(threadId, message.externalId);
    }
    if (waiting) {
      this.#markSent(waiting, message);
      return { change: "own", callsAgent: false };
    }
    return {
      change: "new",
      callsAgent: this.#moveTurn(String(channel["id"]), message, message.createdAt, true),
    };
  }

  #receiveKnown(channel: Row, known: Row, message: IncomingMessage, occasion: Occasion): Received {
    const nothing = (change: "duplicate" | "stale"): Received => ({ change, callsAgent: false });
    if (Number(known["deleted"]) === 1) return nothing("stale");
    const knownAt = Number(known["updated_at"]);
    if (message.updatedAt < knownAt) return nothing("stale");
    const foreign = foreignEditor(message, occasion);
    if (sameText(String(known["body"]), message.body)) {
      // A fetch can find a change before the event that says who made it.
      const settles = occasion.type === "edited" && Number(known["editor_known"]) === 0;
      this.#db
        .prepare(
          `UPDATE messages SET updated_at = ?1, editor_known = MAX(editor_known, ?2),
             edited_by = CASE ?2 WHEN 1 THEN ?3 ELSE edited_by END WHERE id = ?4`,
        )
        .run(message.updatedAt, settles ? 1 : 0, foreign, Number(known["id"]));
      if (!settles) return nothing("duplicate");
      const calls = message.authorKind === "me" && foreign === null;
      return {
        change: "updated",
        callsAgent:
          calls && this.#moveTurn(String(channel["id"]), message, message.updatedAt, false),
      };
    }
    // An edit within the second of the comment itself carries the same time as the first version.
    if (occasion.type === "created") return nothing("stale");

    this.#db
      .prepare(
        "UPDATE messages SET body = ?, updated_at = ?, edited = 1, edited_by = ?, agent_saw = 0, editor_known = ? WHERE id = ?",
      )
      .run(
        message.body,
        message.updatedAt,
        foreign,
        occasion.type === "edited" ? 1 : 0,
        Number(known["id"]),
      );
    // Anyone with write access can change this person's comment, so only their own edit counts.
    const counts =
      message.authorKind === "me"
        ? occasion.type === "edited" && foreign === null
        : message.authorKind === "agent" &&
          mentions(message.body, this.#me) &&
          !mentions(String(known["body"]), this.#me);
    return {
      change: "updated",
      callsAgent:
        counts && this.#moveTurn(String(channel["id"]), message, message.updatedAt, false),
    };
  }

  /** Greys a message out for good. A copy of it that arrives later stays deleted. */
  receiveDeletion(thread: ThreadInfo, message: IncomingMessage): Received["change"] {
    return transaction(this.#db, () => {
      const threadId = this.#saveThread(thread);
      if (!this.#channelOfThread(threadId)) return "no_channel";
      const known = this.#db
        .prepare("SELECT id, deleted FROM messages WHERE thread_id = ? AND external_id = ?")
        .get(threadId, message.externalId);
      if (known && Number(known["deleted"]) === 1) return "duplicate";
      if (!known) this.#insertMessage(threadId, { ...message, body: "" });
      this.#db
        .prepare(
          "UPDATE messages SET deleted = 1, body = '' WHERE thread_id = ? AND external_id = ?",
        )
        .run(threadId, message.externalId);
      return "updated";
    });
  }

  /** News about the issue itself: its title, or that it was closed. */
  receiveThread(thread: ThreadInfo): void {
    transaction(this.#db, () => this.#saveThread(thread));
  }

  /**
   * Marks what GitHub no longer lists as deleted, after a fetch of the whole thread that began at
   * `startedAt`. Anything newer than that may simply have missed the fetch.
   */
  forgetMissing(channelId: string, present: ReadonlySet<string>, startedAt: number): number {
    return transaction(this.#db, () => {
      const target = this.target(channelId);
      if (!target) return 0;
      const rows = this.#db
        .prepare(
          "SELECT id, external_id FROM messages WHERE thread_id = ? AND deleted = 0 AND created_at < ?",
        )
        .all(target.threadId, startedAt - CLOCK_SLACK_MS);
      const missing = rows.filter((row) => !present.has(String(row["external_id"])));
      const update = this.#db.prepare("UPDATE messages SET deleted = 1, body = '' WHERE id = ?");
      for (const row of missing) update.run(Number(row["id"]));
      return missing.length;
    });
  }

  #saveThread(thread: ThreadInfo): number {
    const key = threadKey(thread);
    const { repo, number } = thread.source === "github" ? thread : { repo: null, number: null };
    const row = this.#db
      .prepare(
        `INSERT INTO threads (source, key, repo, number, kind, title, url, state, private, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, key) DO UPDATE SET
           repo = excluded.repo, kind = excluded.kind, title = excluded.title, url = excluded.url,
           state = excluded.state, private = excluded.private, updated_at = excluded.updated_at
         WHERE excluded.updated_at >= threads.updated_at
         RETURNING id`,
      )
      .get(
        thread.source,
        key,
        repo,
        number,
        thread.kind,
        thread.title,
        thread.url,
        thread.state,
        thread.private ? 1 : 0,
        thread.updatedAt,
      );
    if (row) return Number(row["id"]);
    // Older news than what is known: the row stays as it is.
    const known = this.#db
      .prepare("SELECT id FROM threads WHERE source = ? AND key = ?")
      .get(thread.source, key);
    return Number(known!["id"]);
  }

  #noteActivity(threadId: number, message: IncomingMessage): void {
    this.#db
      .prepare(
        `UPDATE threads SET last_activity_at = ?, last_author = ?, last_excerpt = ?
         WHERE id = ? AND (last_activity_at IS NULL OR last_activity_at <= ?)`,
      )
      .run(message.createdAt, message.author, excerpt(message.body), threadId, message.createdAt);
  }

  #insertMessage(threadId: number, message: IncomingMessage): void {
    this.#db
      .prepare(
        `INSERT INTO messages
           (thread_id, external_id, author, author_kind, body, images, url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        threadId,
        message.externalId,
        message.author,
        message.authorKind,
        message.body,
        JSON.stringify(message.images ?? []),
        message.url,
        message.createdAt,
        message.updatedAt,
      );
  }

  /**
   * Whose turn it is after a message. This person's message hands it to the agent, and an agent
   * takes it back by tagging this person. Anyone else changes nothing.
   *
   * Returns whether the agent was called.
   */
  #moveTurn(
    channelId: string,
    message: Pick<IncomingMessage, "authorKind" | "body">,
    at: number,
    isNew: boolean,
  ): boolean {
    if (message.authorKind === "other") return false;
    const fresh = this.#db
      .prepare("SELECT status, turn, turn_at FROM channels WHERE id = ?")
      .get(channelId)!;
    const calls = message.authorKind === "me";
    const tagged = !calls && mentions(message.body, this.#me);
    const done = fresh["status"] === "done";
    let turn: Turn;
    if (calls) turn = "agent";
    else if (tagged) turn = "me";
    else if (done || fresh["turn"] === null) turn = "agent";
    else return false;

    // A message that nobody has seen yet reopens a finished channel, however late it is. In an open
    // channel, a late message doesn't undo the turn that a newer one set.
    const reopens = done && isNew;
    const turnAt = time(fresh["turn_at"]);
    if (!reopens && turnAt !== null && at < turnAt) return calls && isNew;
    this.#db
      .prepare("UPDATE channels SET status = 'open', turn = ?, turn_at = ? WHERE id = ?")
      .run(turn, at, channelId);
    return calls;
  }

  // ── What this person sends ──────────────────────────────────────────────────────────────────

  /**
   * Saves a message before anyone tries to post it. `id` comes from the sender, so sending the same
   * one again after a lost answer saves nothing twice.
   *
   * This person's message moves the turn right away. An agent's moves it once it is on GitHub, so
   * that nobody is told of an answer that GitHub then refuses.
   */
  enqueue(
    channelId: string,
    id: string,
    body: string,
    sender: Sender = { kind: "me", name: this.#me },
  ): "saved" | "known" | "conflict" {
    return transaction(this.#db, () => {
      const known = this.#db.prepare("SELECT channel_id, body FROM outbox WHERE id = ?").get(id);
      if (known) {
        return known["channel_id"] === channelId && known["body"] === body ? "known" : "conflict";
      }
      const now = this.#now();
      this.#db
        .prepare(
          `INSERT INTO outbox (id, channel_id, sender_kind, sender, body, state, created_at, reply_to)
           VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
        )
        .run(id, channelId, sender.kind, sender.name, body, now, this.#commitToAnswer(channelId));
      if (sender.kind === "agent") return "saved";
      const message = { authorKind: sender.kind, body };
      if (this.#moveTurn(channelId, message, wholeSecond(now), true)) this.doorbell.ring(channelId);
      return "saved";
    });
  }

  /**
   * The commit that an answer goes under: the newest one of this person's that the agent has been
   * shown, so that it doesn't seem to answer words that it hasn't seen. Null on GitHub.
   */
  #commitToAnswer(channelId: string): string | null {
    const target = this.target(channelId);
    if (target?.source !== "devnull") return null;
    const row = this.#db
      .prepare(
        `SELECT external_id FROM messages WHERE thread_id = ? AND author_kind = 'me'
         ORDER BY agent_saw DESC, created_at DESC, id DESC LIMIT 1`,
      )
      .get(target.threadId);
    return row ? String(row["external_id"]) : target.root;
  }

  /** Claims a waiting message for one attempt. False when it isn't waiting any more. */
  startSending(id: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE outbox SET state = 'sending', error = NULL, attempted_at = ?
         WHERE id = ? AND ${mayBecome("sending")}`,
      )
      .run(this.#now(), id);
    return Number(result.changes) === 1;
  }

  /** GitHub confirmed the comment, in its answer or because the hub found it on the issue. */
  settle(id: string, message: IncomingMessage): void {
    transaction(this.#db, () => {
      const row = this.#db
        .prepare(
          `SELECT o.id, o.state, o.sender_kind, o.body, o.created_at, c.id AS channel_id, c.thread_id
           FROM outbox o JOIN channels c ON c.id = o.channel_id WHERE o.id = ?`,
        )
        .get(id);
      if (!row) return;
      // An event can match the wrong one of two messages with the same text. GitHub's answer knows
      // better, so the other one goes back to being unconfirmed.
      this.#db
        .prepare(
          "UPDATE outbox SET state = 'unsure', external_id = NULL WHERE external_id = ? AND id <> ? AND channel_id = ?",
        )
        .run(message.externalId, id, String(row["channel_id"]));
      const known = this.#db
        .prepare("SELECT id FROM messages WHERE thread_id = ? AND external_id = ?")
        .get(Number(row["thread_id"]), message.externalId);
      if (!known) {
        this.#insertMessage(Number(row["thread_id"]), message);
        this.#noteActivity(Number(row["thread_id"]), message);
      }
      this.#markSent(row, message);
    });
  }

  /** GitHub refused the message, or never answered. A message confirmed meanwhile stays sent. */
  markUnsent(id: string, state: "failed" | "unsure", error: string): void {
    this.#db
      .prepare(
        `UPDATE outbox SET state = ?, error = ? WHERE id = ? AND ${mayBecome(state)}
           AND state <> 'sent'`,
      )
      .run(state, error, id);
  }

  /** Puts a message back in line, with the reason if it has to wait there. */
  requeue(id: string, error: string | null = null): boolean {
    const result = this.#db
      .prepare(
        `UPDATE outbox SET state = 'queued', error = ? WHERE id = ? AND ${mayBecome("queued")}`,
      )
      .run(error, id);
    return Number(result.changes) === 1;
  }

  /** Drops a message that isn't on its way. */
  discard(id: string): boolean {
    const result = this.#db
      .prepare(`DELETE FROM outbox WHERE id = ? AND state IN ${inList(DISCARDABLE)}`)
      .run(id);
    return Number(result.changes) === 1;
  }

  /** After a restart, nobody is waiting for GitHub's answer any more. */
  recoverAfterRestart(): void {
    this.doorbell.tidy();
    this.#db
      .prepare("UPDATE outbox SET state = 'unsure', error = ? WHERE state = 'sending'")
      .run("The hub restarted before it had an answer.");
    this.#db
      .prepare("DELETE FROM outbox WHERE state = 'sent' AND created_at < ?")
      .run(this.#now() - SENT_KEPT_MS);
    this.#db
      .prepare(
        `DELETE FROM threads WHERE last_activity_at < ?
         AND id NOT IN (SELECT thread_id FROM channels) AND id NOT IN (SELECT thread_id FROM messages)`,
      )
      .run(this.#now() - OTHER_KEPT_MS);
  }

  outboxRow(id: string): OutboxRow | null {
    const row = this.#db.prepare("SELECT * FROM outbox WHERE id = ?").get(id);
    return row ? toOutboxRow(row) : null;
  }

  /** Messages of one kind of sender that nobody has tried to post yet, oldest first. */
  queued(sender: Sender["kind"]): OutboxRow[] {
    return this.#db
      .prepare(
        "SELECT * FROM outbox WHERE state = 'queued' AND sender_kind = ? ORDER BY created_at, rowid",
      )
      .all(sender)
      .map(toOutboxRow);
  }

  /** What agents wrote that may not be on GitHub yet, oldest first. */
  answersOnTheWay(): OutboxRow[] {
    return this.#db
      .prepare(
        `SELECT * FROM outbox WHERE state IN ('queued', 'unsure') AND sender_kind = 'agent'
         ORDER BY created_at, rowid`,
      )
      .all()
      .map(toOutboxRow);
  }

  /** The same words from the same agent a moment ago, which a session sends when it lost the answer. */
  sameAnswer(channelId: string, name: string, body: string): OutboxRow | null {
    const rows = this.#db
      .prepare(
        `SELECT * FROM outbox WHERE channel_id = ? AND sender_kind = 'agent' AND sender = ?
           AND state <> 'failed' AND created_at > ? ORDER BY created_at DESC, rowid DESC`,
      )
      .all(channelId, name, this.#now() - SAME_ANSWER_MS);
    return rows.map(toOutboxRow).find((row) => sameText(row.body, body)) ?? null;
  }

  /** Whether another message already stands for this comment. */
  isClaimed(channelId: string, externalId: string, exceptId: string): boolean {
    return (
      this.#db
        .prepare("SELECT 1 FROM outbox WHERE channel_id = ? AND external_id = ? AND id <> ?")
        .get(channelId, externalId, exceptId) !== undefined
    );
  }

  /**
   * The message in the outbox that a comment is a copy of. This is what stops a
   * second call when the hub restarts after GitHub took a comment but before the hub noted its ID.
   */
  #findUnconfirmed(channel: Row, message: IncomingMessage): Row | null {
    const rows = this.#db
      .prepare(
        `SELECT * FROM outbox WHERE channel_id = ? AND sender_kind = ?
           AND ${mayBecome("sent")} ORDER BY attempted_at, rowid`,
      )
      .all(String(channel["id"]), message.authorKind);
    return (
      rows.find(
        (row) =>
          sameText(String(row["body"]), message.body) &&
          message.createdAt >= Number(row["attempted_at"]) - CLOCK_SLACK_MS,
      ) ?? null
    );
  }

  #markSent(row: Row, message: IncomingMessage): void {
    this.#db
      .prepare("UPDATE outbox SET state = 'sent', error = NULL, external_id = ? WHERE id = ?")
      .run(message.externalId, String(row["id"]));
    // An agent that read it while it was on its way has seen it.
    this.#db
      .prepare(
        `UPDATE messages SET agent_saw = 1 WHERE external_id = ?
           AND thread_id = (SELECT thread_id FROM channels WHERE id = ?)
           AND (SELECT agent_saw FROM outbox WHERE id = ?) = 1`,
      )
      .run(message.externalId, String(row["channel_id"]), String(row["id"]));
    if (row["sender_kind"] === "agent") {
      if (row["state"] === "sent") return;
      const answer = { authorKind: "agent", body: String(row["body"]) } as const;
      this.#moveTurn(String(row["channel_id"]), answer, message.createdAt, true);
      return;
    }
    // The turn was stamped with the hub's clock. GitHub's is the one that the next event uses.
    this.#db
      .prepare("UPDATE channels SET turn_at = ? WHERE id = ? AND turn_at = ?")
      .run(message.createdAt, String(row["channel_id"]), wholeSecond(Number(row["created_at"])));
  }

  // ── Channels ────────────────────────────────────────────────────────────────────────────────

  /** Binds a channel to a thread. If the thread has one already, that is the one returned. */
  createChannel(thread: ThreadInfo, name: string): { id: string; created: boolean } {
    return transaction(this.#db, () => {
      const threadId = this.#saveThread(thread);
      const existing = this.#channelOfThread(threadId);
      if (existing) return { id: String(existing["id"]), created: false };
      const id = randomUUID();
      this.#db
        .prepare("INSERT INTO channels (id, thread_id, name, created_at) VALUES (?, ?, ?, ?)")
        .run(id, threadId, name, this.#now());
      return { id, created: true };
    });
  }

  findChannel(ref: ThreadRef): string | null {
    const row = this.#db
      .prepare(
        "SELECT c.id FROM channels c JOIN threads t ON t.id = c.thread_id WHERE t.source = ? AND t.key = ?",
      )
      .get(ref.source, threadKey(ref));
    return row ? String(row["id"]) : null;
  }

  rename(id: string, name: string): void {
    this.#db.prepare("UPDATE channels SET name = ? WHERE id = ?").run(name, id);
  }

  /** A finished channel is nobody's turn. It opens again when an agent or this person writes. */
  setStatus(id: string, status: "open" | "done"): void {
    if (status === "done") {
      this.#db.prepare("UPDATE channels SET status = 'done', turn = NULL WHERE id = ?").run(id);
    } else {
      this.#db
        .prepare(
          "UPDATE channels SET status = 'open', turn = 'me', turn_at = ? WHERE id = ? AND status = 'done'",
        )
        .run(wholeSecond(this.#now()), id);
    }
  }

  /**
   * Says which agent a channel wakes, by name, or that it wakes none. An agent that comes to a
   * channel where this person had the last word is called for what is waiting there.
   */
  setAgent(id: string, name: string | null): void {
    transaction(this.#db, () => this.#setAgent(id, name));
  }

  #setAgent(id: string, name: string | null): void {
    const agentId = name === null ? null : this.doorbell.ensure(name);
    const before = this.#db
      .prepare("SELECT agent_id, status, thread_id FROM channels WHERE id = ?")
      .get(id);
    if (!before || before["agent_id"] === agentId) return;
    this.#db.prepare("UPDATE channels SET agent_id = ? WHERE id = ?").run(agentId, id);
    // For a new agent, only what no agent has answered yet is news.
    this.#markSeen(id);
    if (agentId === null || before["status"] === "done") return;
    const last = this.#db
      .prepare(
        `SELECT kind FROM (
             SELECT author_kind AS kind, created_at FROM messages
               WHERE thread_id = ? AND deleted = 0 AND author_kind <> 'other'
                 AND (body <> '' OR images <> '[]')
             UNION ALL
             SELECT sender_kind, created_at FROM outbox WHERE channel_id = ? AND state <> 'sent'
           ) ORDER BY created_at DESC LIMIT 1`,
      )
      .get(Number(before["thread_id"]), id);
    if (last?.["kind"] === "me") this.doorbell.ringAgent(agentId);
  }

  // ── Passes from claw ────────────────────────────────────────────────────────────────────────

  pass(channelId: string): Secret | null {
    const row = this.#db.prepare("SELECT pass FROM channels WHERE id = ?").get(channelId);
    const pass = text(row?.["pass"]);
    return pass === null ? null : new Secret(pass);
  }

  /** Channels on GitHub whose agent can't answer through the hub yet. */
  withoutPass(): ChannelTarget[] {
    return this.#db
      .prepare(
        `${SELECT_TARGET} WHERE c.agent_id IS NOT NULL AND c.pass IS NULL AND t.source = 'github'`,
      )
      .all()
      .map(toTarget);
  }

  savePass(channelId: string, pass: Secret): void {
    this.#db
      .prepare("UPDATE channels SET pass = ?, pass_problem = NULL WHERE id = ?")
      .run(passForFile(pass), channelId);
  }

  /** claw gave no pass, or no longer takes this one. True if that is news. */
  dropPass(channelId: string, problem: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE channels SET pass = NULL, pass_problem = ?1
         WHERE id = ?2 AND (pass IS NOT NULL OR pass_problem IS NOT ?1)`,
      )
      .run(problem, channelId);
    return Number(result.changes) === 1;
  }

  pairAgent(name: string, place: Place, sessionId: string): Paired {
    return transaction(this.#db, () => this.doorbell.pair(name, place, sessionId));
  }

  /** Lets the session behind a code in, as the agent of one channel. False if the code has ended. */
  approveSession(code: string, channelId: string, name: string): boolean {
    return transaction(this.#db, () => {
      const pairing = this.pairings.find(code);
      if (!pairing || pairing.session === null) return false;
      this.pairings.close(code);
      this.doorbell.pairWithToken(name, pairing.box, pairing.session, pairing.hash);
      this.#setAgent(channelId, name);
      return true;
    });
  }

  /** Lets the program on a box in. */
  approveBox(code: string, name: string): "approved" | "gone" | "name taken" {
    return transaction(this.#db, () => {
      const pairing = this.pairings.find(code);
      if (!pairing || pairing.kind !== "box") return "gone";
      if (this.doorbell.addKey("box", name, pairing.hash) === null) return "name taken";
      this.pairings.close(code);
      return "approved";
    });
  }

  /** Takes what a session says, and hands it the call that waits for it. Null for a wrong token. */
  answerSession(
    hash: string,
    report: SessionReport,
  ): { agent: string | null; call: LoadedCall | null; changed: boolean } | null {
    return transaction(this.#db, () => {
      const agent = this.doorbell.agentWithToken(hash);
      if (!agent) {
        return this.pairings.isOpen(hash) ? { agent: null, call: null, changed: false } : null;
      }
      let changed = this.doorbell.noteListening(agent.id, report.session);
      if (report.done && this.doorbell.noteOwnOutcome(agent.id, report.done)) changed = true;
      const taken = this.doorbell.takeOwnCall(agent.id, report.holding, report.ready);
      const call = taken && this.#load(taken);
      return { agent: agent.name, call, changed: changed || taken !== null };
    });
  }

  /** Takes a box's report, and hands it the calls that wait for it. */
  answerBox(boxId: number, report: BoxReport): { calls: LoadedCall[]; changed: boolean } {
    return transaction(this.#db, () => {
      let changed = this.doorbell.noteBox(boxId, report);
      for (const done of report.done) {
        if (this.doorbell.noteOutcome(boxId, done)) changed = true;
      }
      // Without a sign-in, every call would fail. It is better off waiting.
      const takes = report.wantsCalls && report.signedIn !== false;
      const taken = takes ? this.doorbell.takeCalls(boxId, report) : [];
      const calls = taken.flatMap((call) => this.#load(call) ?? []);
      return { calls, changed: changed || taken.length > 0 };
    });
  }

  /** Puts together what a call brings: every word of this person that the agent hasn't heard yet. */
  #load(call: TakenCall): LoadedCall | null {
    const channels = this.#channelsOf(call.agentId);
    const unheard = channels.map((row) => this.#asAgentSees(row, "unheard"));
    // Called again after a call that led nowhere. Then what it hasn't answered goes in once more.
    const views = unheard.some(({ hasNews }) => hasNews)
      ? unheard
      : channels.map((row) => this.#asAgentSees(row, "unanswered"));
    const news = views.filter(({ hasNews }) => hasNews);
    if (news.length === 0) {
      this.doorbell.drop(call.id);
      return null;
    }
    this.doorbell.noteHanded(call.id, {
      messages: news.flatMap(({ handed }) => handed.messages),
      outbox: news.flatMap(({ handed }) => handed.outbox),
    });
    return { ...call, news: news.map(({ channel }) => channel) };
  }

  #channelsOf(agentId: number, channelId?: string): Row[] {
    return this.#db
      .prepare(
        `SELECT c.id, c.status, c.pass, t.id AS thread_id, t.source, t.url
         FROM channels c JOIN threads t ON t.id = c.thread_id
         WHERE c.agent_id = ? AND (? IS NULL OR c.id = ?) ORDER BY c.turn_at DESC, c.id`,
      )
      .all(agentId, channelId ?? null, channelId ?? null);
  }

  /**
   * What an agent finds when it reads its channels, or one of them. Reading answers the call that
   * brought it here. Null when no session has paired under this name.
   */
  readAsAgent(name: string, channelId?: string): AgentChannel[] | null {
    return transaction(this.#db, () => {
      const agent = this.#db
        .prepare("SELECT id FROM agents WHERE name = ? AND place IS NOT NULL")
        .get(name);
      if (!agent) return null;
      const agentId = Number(agent["id"]);
      const channels = this.#channelsOf(agentId, channelId).map((row) => {
        const { channel } = this.#asAgentSees(row, "unanswered");
        this.#markSeen(channel.id);
        return channel;
      });
      // A look at one channel leaves the call standing if another one has news too.
      if (channelId === undefined) this.doorbell.noteRead(agentId);
      return channels;
    });
  }

  /** One of the channels that this person gave to a paired agent, or null. */
  channelOfAgent(
    name: string,
    channelId: string,
  ): { url: string; source: Source; canAnswer: boolean } | null {
    const row = this.#db
      .prepare(
        `SELECT t.url, t.source, c.pass FROM channels c JOIN threads t ON t.id = c.thread_id
         JOIN agents a ON a.id = c.agent_id
         WHERE c.id = ? AND a.name = ? AND a.place IS NOT NULL`,
      )
      .get(channelId, name);
    return row
      ? { url: String(row["url"]), source: toSource(row["source"]), canAnswer: canAnswer(row) }
      : null;
  }

  #markSeen(channelId: string): void {
    this.#db
      .prepare(
        "UPDATE messages SET agent_saw = 1 WHERE agent_saw = 0 AND thread_id = (SELECT thread_id FROM channels WHERE id = ?)",
      )
      .run(channelId);
    this.#db
      .prepare("UPDATE outbox SET agent_saw = 1 WHERE agent_saw = 0 AND channel_id = ?")
      .run(channelId);
  }

  /**
   * `unanswered` marks what the agent hasn't heard or hasn't answered, for an agent that looks by
   * itself. `unheard` marks and shows only what it hasn't heard, for a message to a session that
   * remembers the rest.
   */
  #asAgentSees(
    channel: Row,
    news: "unheard" | "unanswered",
  ): { channel: AgentChannel; hasNews: boolean; handed: Handed } {
    const id = String(channel["id"]);
    const rows = this.#db
      .prepare(
        `SELECT id, author, author_kind AS kind, body, images, created_at, edited_by, editor_known, agent_saw,
           updated_at,
           CASE edited WHEN 1 THEN updated_at ELSE created_at END AS changed_at
         FROM messages WHERE thread_id = ? AND deleted = 0
           AND (body <> '' OR images <> '[]') ORDER BY created_at, id`,
      )
      .all(Number(channel["thread_id"]));
    // The agent is called before GitHub has the comment, so what is still on its way counts too.
    const onTheWay = this.#db
      .prepare(
        `SELECT id, sender AS author, sender_kind AS kind, body, created_at, created_at AS changed_at,
           agent_saw
         FROM outbox WHERE channel_id = ? AND state <> 'sent' ORDER BY created_at, rowid`,
      )
      .all(id);
    // Words that somebody else put into this person's mouth would read as theirs.
    const trusted = rows.filter(
      (row) =>
        row["kind"] === "agent" ||
        (row["kind"] === "me" && row["edited_by"] === null && Number(row["editor_known"]) === 1),
    );
    const shown = [...trusted, ...onTheWay];
    const lastWord = shown
      .filter((row) => row["kind"] === "agent")
      .reduce((latest, row) => Math.max(latest, Number(row["created_at"])), 0);
    const isUnheard = (row: Row) => Number(row["agent_saw"]) === 0;
    const lines = shown.map((row): AgentLine => {
      const fromMe = row["kind"] === "me";
      const unanswered = news === "unanswered" && Number(row["changed_at"]) > lastWord;
      return {
        author: String(row["author"]),
        fromMe,
        body: [String(row["body"]), ...toImages(row["images"]).map((url) => `Picture: ${url}`)]
          .join("\n")
          .trim(),
        at: Number(row["created_at"]),
        isNew: fromMe && (isUnheard(row) || unanswered),
      };
    });
    const firstNew = lines.findIndex((line) => line.isNew);
    const end = firstNew === -1 ? lines.length : firstNew;
    let start = Math.max(0, end - CONTEXT_LINES);
    if (news === "unheard") {
      while (start < end && !shown.slice(start, end).every(isUnheard)) start += 1;
    }
    return {
      channel: {
        id,
        source: toSource(channel["source"]),
        url: String(channel["url"]),
        done: channel["status"] === "done",
        canAnswer: canAnswer(channel),
        lines: lines.slice(start),
        earlier: start,
        hidden: rows.length - trusted.length,
      },
      hasNews: firstNew !== -1,
      handed: {
        messages: trusted
          .filter(isUnheard)
          .map((row) => ({ id: Number(row["id"]), updatedAt: Number(row["updated_at"]) })),
        outbox: onTheWay.filter(isUnheard).map((row) => String(row["id"])),
      },
    };
  }

  /** Removes the channel and the hub's copy of its messages. The conversation stays where it is. */
  removeChannel(id: string): void {
    transaction(this.#db, () => {
      const target = this.target(id);
      if (!target) return;
      this.#db.prepare("DELETE FROM channels WHERE id = ?").run(id);
      this.#db.prepare("DELETE FROM messages WHERE thread_id = ?").run(target.threadId);
      if (target.source === "devnull") {
        // Nothing keeps it up to date without a channel.
        this.#db.prepare("DELETE FROM threads WHERE id = ?").run(target.threadId);
        return;
      }
      this.#db.prepare("UPDATE threads SET synced_at = NULL WHERE id = ?").run(target.threadId);
    });
  }

  markRead(id: string, upTo: number): boolean {
    const result = this.#db
      .prepare("UPDATE channels SET read_upto = ? WHERE id = ? AND read_upto < ?")
      .run(upTo, id, upTo);
    return Number(result.changes) === 1;
  }

  markAllRead(id: string): void {
    this.#db
      .prepare(
        `UPDATE channels SET read_upto = COALESCE(
           (SELECT MAX(m.id) FROM messages m WHERE m.thread_id = channels.thread_id), 0)
         WHERE id = ?`,
      )
      .run(id);
  }

  markSynced(id: string, at: number): void {
    this.#db
      .prepare(
        "UPDATE threads SET synced_at = ? WHERE id = (SELECT thread_id FROM channels WHERE id = ?)",
      )
      .run(at, id);
  }

  target(id: string): ChannelTarget | null {
    const row = this.#db.prepare(`${SELECT_TARGET} WHERE c.id = ?`).get(id);
    return row ? toTarget(row) : null;
  }

  openTargets(): ChannelTarget[] {
    return this.#db
      .prepare(`${SELECT_TARGET} WHERE c.status = 'open' ORDER BY t.synced_at`)
      .all()
      .map(toTarget);
  }

  #channelOfThread(threadId: number): Row | null {
    return this.#db.prepare("SELECT * FROM channels WHERE thread_id = ?").get(threadId) ?? null;
  }

  // ── What the page shows ─────────────────────────────────────────────────────────────────────

  state(): StateView {
    const other = this.#db
      .prepare(
        `SELECT t.* FROM threads t
         WHERE t.last_activity_at IS NOT NULL AND t.id NOT IN (SELECT thread_id FROM channels)
         ORDER BY t.last_activity_at DESC LIMIT ?`,
      )
      .all(OTHER_SHOWN);
    return {
      channels: this.#summaries(),
      agents: this.doorbell.agents(),
      boxes: this.doorbell.boxes(),
      other: other.map((row): OtherThread => ({
        ...toThreadView(row),
        lastActivityAt: Number(row["last_activity_at"]),
        lastAuthor: text(row["last_author"]),
        lastExcerpt: text(row["last_excerpt"]),
      })),
    };
  }

  channel(id: string): ChannelView | null {
    const summary = this.#summaries(id)[0];
    const target = this.target(id);
    if (!summary || !target) return null;
    const rows = this.#db
      .prepare(
        "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
      )
      .all(target.threadId, MESSAGES_SHOWN);
    const total = this.#db
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?")
      .get(target.threadId);
    const outbox = this.#db
      .prepare("SELECT * FROM outbox WHERE channel_id = ? ORDER BY created_at, rowid")
      .all(id);
    return {
      channel: summary,
      messages: rows.toReversed().map(toMessageView),
      olderCount: Number(total!["n"]) - rows.length,
      readUpTo: target.readUpTo,
      outbox: outbox.flatMap((row) => toOutboxView(toOutboxRow(row)) ?? []),
    };
  }

  #summaries(id?: string): ChannelSummary[] {
    return this.#db
      .prepare(
        `SELECT t.*, c.id AS channel_id, c.name, c.status, c.turn, c.turn_at, c.pass_problem,
           (SELECT a.name FROM agents a WHERE a.id = c.agent_id) AS agent,
           (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.id > c.read_upto
              AND m.deleted = 0 AND m.author_kind <> 'me') AS unread,
           (SELECT COUNT(*) FROM outbox o WHERE o.channel_id = c.id AND o.state <> 'sent'
              AND (o.sender_kind = 'me' OR o.state = 'failed')) AS unsent
         FROM channels c JOIN threads t ON t.id = c.thread_id
         WHERE ? IS NULL OR c.id = ?
         ORDER BY MAX(COALESCE(t.last_activity_at, 0), COALESCE(c.turn_at, 0)) DESC, c.id`,
      )
      .all(id ?? null, id ?? null)
      .map((row): ChannelSummary => ({
        id: String(row["channel_id"]),
        name: String(row["name"]),
        status: row["status"] === "done" ? "done" : "open",
        turn: row["turn"] === null ? null : oneOf(row["turn"], ["agent", "me"]),
        unread: Number(row["unread"]),
        unsent: Number(row["unsent"]),
        agent: text(row["agent"]),
        answerProblem: row["agent"] === null ? null : text(row["pass_problem"]),
        lastActivityAt:
          Math.max(time(row["last_activity_at"]) ?? 0, time(row["turn_at"]) ?? 0) || null,
        lastAuthor: text(row["last_author"]),
        lastExcerpt: text(row["last_excerpt"]),
        thread: toThreadView(row),
      }));
  }
}

/** Who changed a message, if that wasn't its own author. */
function foreignEditor(message: IncomingMessage, occasion: Occasion): string | null {
  if (occasion.type !== "edited") return null;
  const { login, kind } = occasion.editor;
  const own = login.toLowerCase() === message.author.toLowerCase() && kind === message.authorKind;
  return own ? null : login;
}

const toSource = (value: unknown): Source => oneOf(value, ["github", "devnull"]);

/** claw needs a pass for each issue. The bridge has one token for everything. */
const canAnswer = (row: Row) => row["source"] === "devnull" || row["pass"] !== null;

function toImages(value: unknown): string[] {
  const images: unknown = typeof value === "string" ? JSON.parse(value) : [];
  return Array.isArray(images) ? images.filter((url) => typeof url === "string") : [];
}

function toRef(row: Row): ThreadRef {
  return toSource(row["source"]) === "devnull"
    ? { source: "devnull", root: String(row["key"]) }
    : { source: "github", repo: String(row["repo"]), number: Number(row["number"]) };
}

function toTarget(row: Row): ChannelTarget {
  return {
    ...toRef(row),
    id: String(row["id"]),
    threadId: Number(row["thread_id"]),
    syncedAt: time(row["synced_at"]),
    readUpTo: Number(row["read_upto"]),
  };
}

function toThreadView(row: Row): ThreadView {
  return {
    ...toRef(row),
    title: String(row["title"]),
    url: String(row["url"]),
    state: oneOf(row["state"], ["open", "closed", "merged"]),
    private: Number(row["private"]) === 1,
  };
}

function toMessageView(row: Row): MessageView {
  return {
    id: Number(row["id"]),
    author: String(row["author"]),
    authorKind: oneOf(row["author_kind"], ["me", "agent", "other"]),
    body: String(row["body"]),
    images: toImages(row["images"]),
    url: String(row["url"]),
    createdAt: Number(row["created_at"]),
    edited: Number(row["edited"]) === 1,
    editedBy: text(row["edited_by"]),
    deleted: Number(row["deleted"]) === 1,
  };
}

/** What the page shows. A sent message is a comment by now, so it has no place in the outbox. */
function toOutboxView(row: OutboxRow): OutboxView | null {
  const { id, sender, senderKind, body, state, error, createdAt } = row;
  if (state === "sent") return null;
  return { id, sender, senderKind, body, state, error, createdAt };
}

function toOutboxRow(row: Row): OutboxRow {
  return {
    id: String(row["id"]),
    channelId: String(row["channel_id"]),
    sender: String(row["sender"]),
    senderKind: row["sender_kind"] === "agent" ? "agent" : "me",
    body: String(row["body"]),
    state: oneOf(row["state"], OUTBOX_STATES),
    error: text(row["error"]),
    createdAt: Number(row["created_at"]),
    attemptedAt: time(row["attempted_at"]),
    replyTo: text(row["reply_to"]),
  };
}
