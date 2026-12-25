/**
 * Everything the hub remembers, and the rules for it.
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
import { type Db, transaction } from "./db.ts";
import { oneOf } from "./unknown.ts";

export interface ThreadInfo {
  repo: string;
  number: number;
  kind: "issue" | "pull";
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  private: boolean;
  /** GitHub's own "last changed" time, so that late news can't undo newer news. */
  updatedAt: number;
}

export interface IncomingMessage {
  /** The comment's ID, or `body` for the text of the issue itself. */
  externalId: string;
  author: string;
  authorKind: AuthorKind;
  body: string;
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
}

export interface ChannelTarget {
  id: string;
  threadId: number;
  repo: string;
  number: number;
  syncedAt: number | null;
  readUpTo: number;
}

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
const OTHER_KEPT_MS = 30 * 24 * 60 * 60_000;
const SENT_KEPT_MS = 30 * 24 * 60 * 60_000;

const text = (value: unknown) => (typeof value === "string" ? value : null);
const time = (value: unknown) => (value === null || value === undefined ? null : Number(value));
/** GitHub's times have whole seconds, so the hub's own are cut to match before comparing. */
const wholeSecond = (ms: number) => Math.floor(ms / 1000) * 1000;

export class Store {
  readonly #db: Db;
  readonly #me: string;
  readonly #now: () => number;

  constructor(db: Db, options: { me: string; now?: () => number }) {
    this.#db = db;
    this.#me = options.me;
    this.#now = options.now ?? Date.now;
  }

  // ── What arrives ────────────────────────────────────────────────────────────────────────────

  /** Takes in one message, with what the event said about its issue. */
  receive(thread: ThreadInfo, message: IncomingMessage, occasion: Occasion): Received {
    return transaction(this.#db, () => {
      const threadId = this.#saveThread(thread);
      const channel = this.#channelOfThread(threadId);
      // A fetch replays history, so it isn't activity unless the message turns out to be new.
      if (occasion.type !== "fetched") this.#noteActivity(threadId, message);
      if (!channel) return { change: "no_channel", callsAgent: false };
      const known = this.#db
        .prepare("SELECT * FROM messages WHERE thread_id = ? AND external_id = ?")
        .get(threadId, message.externalId);
      return known
        ? this.#receiveKnown(channel, known, message, occasion)
        : this.#receiveNew(channel, threadId, message);
    });
  }

  #receiveNew(channel: Row, threadId: number, message: IncomingMessage): Received {
    const waiting = this.#findUnconfirmed(channel, message);
    this.#insertMessage(threadId, message);
    this.#noteActivity(threadId, message);
    if (waiting) {
      // The turn moved when the message was saved, so this copy changes nothing.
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
    if (sameText(String(known["body"]), message.body)) {
      this.#db
        .prepare("UPDATE messages SET updated_at = ? WHERE id = ?")
        .run(message.updatedAt, Number(known["id"]));
      return nothing("duplicate");
    }
    // An edit within the second of the comment itself carries the same time as the first version.
    if (occasion.type === "created") return nothing("stale");

    const editor = occasion.type === "edited" ? occasion.editor : null;
    const byAuthor =
      editor !== null && editor.login.toLowerCase() === message.author.toLowerCase()
        ? editor.kind === message.authorKind
        : false;
    this.#db
      .prepare(
        "UPDATE messages SET body = ?, updated_at = ?, edited = 1, edited_by = ? WHERE id = ?",
      )
      .run(
        message.body,
        message.updatedAt,
        editor !== null && !byAuthor ? editor.login : null,
        Number(known["id"]),
      );
    // Anyone with write access can change this person's comment, so only their own edit counts.
    const counts =
      message.authorKind === "me"
        ? byAuthor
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
    const key = `${thread.repo.toLowerCase()}#${thread.number}`;
    const row = this.#db
      .prepare(
        `INSERT INTO threads (source, key, repo, number, kind, title, url, state, private, updated_at)
         VALUES ('github', ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, key) DO UPDATE SET
           repo = excluded.repo, kind = excluded.kind, title = excluded.title, url = excluded.url,
           state = excluded.state, private = excluded.private, updated_at = excluded.updated_at
         WHERE excluded.updated_at >= threads.updated_at
         RETURNING id`,
      )
      .get(
        key,
        thread.repo,
        thread.number,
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
      .prepare("SELECT id FROM threads WHERE source = 'github' AND key = ?")
      .get(key);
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
           (thread_id, external_id, author, author_kind, body, url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        threadId,
        message.externalId,
        message.author,
        message.authorKind,
        message.body,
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
   * Saves a message before anyone tries to post it, and moves the turn right away. `id` comes from
   * the sender, so sending the same one again after a lost answer saves nothing twice.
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
          `INSERT INTO outbox (id, channel_id, sender_kind, sender, body, state, created_at)
           VALUES (?, ?, ?, ?, ?, 'queued', ?)`,
        )
        .run(id, channelId, sender.kind, sender.name, body, now);
      this.#moveTurn(channelId, { authorKind: sender.kind, body }, wholeSecond(now), true);
      return "saved";
    });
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
          `SELECT o.id, o.state, o.created_at, c.id AS channel_id, c.thread_id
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

  /** Puts a message back in line after this person asked to send it again. */
  requeue(id: string): boolean {
    const result = this.#db
      .prepare(
        `UPDATE outbox SET state = 'queued', error = NULL WHERE id = ? AND ${mayBecome("queued")}`,
      )
      .run(id);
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
    this.#db
      .prepare("UPDATE outbox SET state = 'unsure', error = ? WHERE state = 'sending'")
      .run("The hub restarted before GitHub answered.");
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

  findChannel(repo: string, number: number): string | null {
    const row = this.#db
      .prepare(
        "SELECT c.id FROM channels c JOIN threads t ON t.id = c.thread_id WHERE t.source = 'github' AND t.key = ?",
      )
      .get(`${repo.toLowerCase()}#${number}`);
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

  /** Removes the channel and the hub's copy of its messages. GitHub keeps the conversation. */
  removeChannel(id: string): void {
    transaction(this.#db, () => {
      const target = this.target(id);
      if (!target) return;
      this.#db.prepare("DELETE FROM channels WHERE id = ?").run(id);
      this.#db.prepare("DELETE FROM messages WHERE thread_id = ?").run(target.threadId);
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
    const row = this.#db
      .prepare(
        `SELECT c.id, c.thread_id, c.read_upto, t.repo, t.number, t.synced_at
         FROM channels c JOIN threads t ON t.id = c.thread_id WHERE c.id = ?`,
      )
      .get(id);
    return row ? toTarget(row) : null;
  }

  openTargets(): ChannelTarget[] {
    return this.#db
      .prepare(
        `SELECT c.id, c.thread_id, c.read_upto, t.repo, t.number, t.synced_at
         FROM channels c JOIN threads t ON t.id = c.thread_id WHERE c.status = 'open'
         ORDER BY t.synced_at`,
      )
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
        `SELECT t.*, c.id AS channel_id, c.name, c.status, c.turn, c.turn_at,
           (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.id > c.read_upto
              AND m.deleted = 0 AND m.author_kind <> 'me') AS unread,
           (SELECT COUNT(*) FROM outbox o WHERE o.channel_id = c.id AND o.state <> 'sent') AS unsent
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
        lastActivityAt:
          Math.max(time(row["last_activity_at"]) ?? 0, time(row["turn_at"]) ?? 0) || null,
        lastAuthor: text(row["last_author"]),
        lastExcerpt: text(row["last_excerpt"]),
        thread: toThreadView(row),
      }));
  }
}

function toTarget(row: Row): ChannelTarget {
  return {
    id: String(row["id"]),
    threadId: Number(row["thread_id"]),
    repo: String(row["repo"]),
    number: Number(row["number"]),
    syncedAt: time(row["synced_at"]),
    readUpTo: Number(row["read_upto"]),
  };
}

function toThreadView(row: Row): ThreadView {
  return {
    source: "github",
    repo: String(row["repo"]),
    number: Number(row["number"]),
    kind: row["kind"] === "pull" ? "pull" : "issue",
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
  };
}
