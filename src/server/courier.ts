/**
 * Carries messages between the hub and the sites where the conversations are.
 *
 * Posting what this person wrote, and fetching what the hub missed, needs their GitHub sign-in, so
 * both run only while the page is open. What an agent answered goes through claw at any time.
 *
 * dev-null.sh is simpler: the hub only posts what agents answered there, and the bridge needs no
 * sign-in of this person's.
 */
import { sameText } from "../shared/text.ts";
import { type Source, threadLabel } from "../shared/threads.ts";
import { type Claw, ClawError } from "./claw.ts";
import { BridgeError, BridgeUnclearError, type DevNull } from "./devnull.ts";
import { type GitHubApi, GitHubError, MAX_COMMENTS } from "./github.ts";
import type { Secret } from "./secret.ts";
import type { Signal } from "./sockudo.ts";
import type { ChannelTarget, IncomingMessage, OutboxRow, Store } from "./store.ts";

/** A fetch asks for a little more than it needs, because clocks differ. */
const OVERLAP_MS = 2 * 60_000;
/** How long a comment can take to show up on the issue after GitHub failed to confirm it. */
const LOOK_AGAIN_MS = 2500;
const CATCH_UP_AT_ONCE = 4;
/** The bridge keeps what it couldn't deliver, so asking it for more is rarely worth it. */
const DEV_NULL_SYNC_MS = 5 * 60_000;
/** A post can be held back for a moment, and the bridge can't see it then. The hub tries each minute. */
const DEV_NULL_PAUSE_MS = 55_000;
/** After this long, a problem that the bridge names isn't one that passes. */
const DEV_NULL_PATIENCE_MS = 60 * 60_000;

export interface CourierOptions {
  store: Store;
  github: GitHubApi;
  signal: Signal;
  /** Posts for agents. Null when the hub doesn't know where claw is. */
  claw?: Claw | null;
  /** Null when the hub isn't connected to dev-null.sh. */
  devNull?: DevNull | null;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export class Courier {
  readonly #options: Required<CourierOptions>;
  /** One line per channel, so its messages reach GitHub in the order they were written. */
  readonly #lines = new Map<string, Promise<void>>();
  readonly #syncs = new Map<string, Promise<void>>();

  constructor(options: CourierOptions) {
    this.#options = {
      now: Date.now,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (message) => console.warn(message),
      claw: null,
      devNull: null,
      ...options,
    };
  }

  /**
   * Posts a saved message as soon as the ones before it are through. `token` decides whose name it
   * goes out in, so it has to belong to the message's sender.
   */
  post(id: string, token: Secret): Promise<void> {
    const row = this.#options.store.outboxRow(id);
    if (!row) return Promise.resolve();
    return this.#inLine(row.channelId, () => this.#deliver(id, token));
  }

  /** Posts whatever this person saved that was never tried, as after a restart. */
  postWaiting(token: Secret): void {
    for (const row of this.#options.store.queued("me")) void this.post(row.id, token);
  }

  /**
   * Sends a message again after this person asked for it. If the first attempt left things unclear,
   * the hub looks at the issue first, so the comment isn't posted twice.
   */
  async retry(id: string, token: Secret): Promise<void> {
    const { store, signal } = this.#options;
    const row = store.outboxRow(id);
    if (!row || row.state === "sent") return;
    if (row.senderKind === "agent") {
      await this.getPass(row.channelId, token);
      if (store.requeue(id)) signal.changed();
      await this.postAnswer(id);
      return;
    }
    await this.#inLine(row.channelId, async () => {
      if (store.outboxRow(id)?.state === "unsure" && (await this.#findOnGitHub(id, token))) return;
      if (store.requeue(id)) signal.changed();
      await this.#deliver(id, token);
    });
  }

  // ── Answers of agents ───────────────────────────────────────────────────────────────────────

  /**
   * Has an agent's answer posted, after the ones before it. Unlike this person's messages, these are
   * tried again by themselves: claw and the bridge look before they post a second time.
   */
  postAnswer(id: string): Promise<void> {
    const row = this.#options.store.outboxRow(id);
    if (!row) return Promise.resolve();
    return this.#inLine(row.channelId, () => this.#deliverAnswer(id));
  }

  /** Tries every answer that may not have arrived. The hub does this each minute. */
  async postAnswers(): Promise<void> {
    await Promise.all(this.#options.store.answersOnTheWay().map(({ id }) => this.postAnswer(id)));
  }

  /** Whether the hub knows who posts for agents on a site. */
  canPostAnswers(source: Source): boolean {
    return (source === "github" ? this.#options.claw : this.#options.devNull) !== null;
  }

  /** What posts this answer, or null when nothing can at the moment. */
  #poster(row: OutboxRow): ((since: number | null) => Promise<IncomingMessage>) | null {
    const { store, claw, devNull, now } = this.#options;
    if (row.replyTo !== null) {
      const { replyTo, sender: agent, body: text } = row;
      const tooSoon = row.attemptedAt !== null && now() - row.attemptedAt < DEV_NULL_PAUSE_MS;
      if (!devNull || tooSoon) return null;
      return (since) => devNull.post({ agent, replyTo, text, since });
    }
    const pass = store.pass(row.channelId);
    return claw && pass && ((since) => claw.postComment(pass, row.body, since));
  }

  async #deliverAnswer(id: string): Promise<void> {
    const { store, signal } = this.#options;
    const row = store.outboxRow(id);
    if (!row || row.state === "sent" || row.state === "failed") return;
    const first = store.answersOnTheWay().find((other) => other.channelId === row.channelId);
    // One that is stuck holds back the ones after it, or they would arrive in the wrong order.
    if (first?.id !== id) return;
    const post = this.#poster(row);
    if (!post) return;
    if (row.state === "unsure") store.requeue(id);
    if (!store.startSending(id)) return;
    try {
      const since = row.attemptedAt === null ? null : row.createdAt;
      const comment = await post(since);
      if (store.isClaimed(row.channelId, comment.externalId, id)) {
        store.markUnsent(id, "failed", "The same words are there already.");
      } else {
        store.settle(id, comment);
      }
    } catch (error) {
      if (error instanceof BridgeError || error instanceof BridgeUnclearError) {
        this.#noteBridgeProblem(row, error);
      } else if (!(error instanceof ClawError)) {
        store.markUnsent(id, "unsure", describe(error));
      } else if (error.status === 401) {
        const problem = `claw wants a new pass: ${error.message}`;
        store.dropPass(row.channelId, problem);
        store.requeue(id, problem);
      } else {
        store.markUnsent(id, "failed", `claw couldn't post it: ${error.message}`);
      }
    }
    signal.changed();
  }

  #noteBridgeProblem(row: OutboxRow, error: BridgeError | BridgeUnclearError): void {
    const { store, now } = this.#options;
    if (error instanceof BridgeUnclearError) {
      const lasts = error.answered && now() - row.createdAt > DEV_NULL_PATIENCE_MS;
      store.markUnsent(row.id, lasts ? "failed" : "unsure", error.message);
    } else if (error.status === 401) {
      store.requeue(row.id, "The dev-null.sh bridge no longer takes the hub's token.");
    } else {
      store.markUnsent(row.id, "failed", `dev-null.sh didn't get it: ${error.message}`);
    }
  }

  /** Gets claw's leave to post in every channel whose agent can't answer through the hub yet. */
  async getPasses(token: Secret): Promise<void> {
    const { store } = this.#options;
    for (const { id } of store.withoutPass()) await this.getPass(id, token);
    await this.postAnswers();
  }

  async getPass(channelId: string, token: Secret): Promise<void> {
    const { store, claw, signal } = this.#options;
    const target = store.target(channelId);
    if (!claw || target?.source !== "github" || store.pass(channelId)) return;
    try {
      store.savePass(channelId, await claw.makePass(token, target.repo, target.number));
      signal.changed();
    } catch (error) {
      if (store.dropPass(channelId, describe(error))) signal.changed();
    }
  }

  /** Resolves when no message is on its way to GitHub, so a deploy can wait for that. */
  async idle(): Promise<void> {
    while (this.#lines.size > 0) await Promise.all(this.#lines.values());
  }

  #inLine(channelId: string, job: () => Promise<void>): Promise<void> {
    const before = this.#lines.get(channelId) ?? Promise.resolve();
    const run = before.then(job).catch((error: unknown) => {
      this.#options.log(`Posting failed: ${describe(error)}`);
    });
    const settled = run.then(() => {
      if (this.#lines.get(channelId) === settled) this.#lines.delete(channelId);
    });
    this.#lines.set(channelId, settled);
    return settled;
  }

  async #deliver(id: string, token: Secret): Promise<void> {
    const { store, github, signal, wait } = this.#options;
    const row = store.outboxRow(id);
    const target = row && store.target(row.channelId);
    if (!row || target?.source !== "github" || !store.startSending(id)) return;
    try {
      const comment = await github.postComment(token, target.repo, target.number, row.body);
      // Whatever app GitHub names, the hub knows who wrote this.
      store.settle(id, { ...comment, authorKind: row.senderKind });
    } catch (error) {
      if (error instanceof GitHubError) {
        store.markUnsent(id, "failed", refusal(error));
      } else {
        store.markUnsent(id, "unsure", describe(error));
        signal.changed();
        await wait(LOOK_AGAIN_MS);
        try {
          await this.#findOnGitHub(id, token);
        } catch (again) {
          this.#options.log(`Couldn't check the issue: ${describe(again)}`);
        }
      }
    }
    signal.changed();
  }

  /** Looks for an unconfirmed message on the issue. True when it no longer needs sending. */
  async #findOnGitHub(id: string, token: Secret): Promise<boolean> {
    const { store, github, signal } = this.#options;
    const row = store.outboxRow(id);
    if (!row || row.state === "sent") return true;
    const target = store.target(row.channelId);
    if (target?.source !== "github") return true;
    const since = (row.attemptedAt ?? row.createdAt) - OVERLAP_MS;
    const comments = await github.fetchComments(token, target.repo, target.number, since);
    const found = comments.find(
      (comment) =>
        comment.authorKind === row.senderKind &&
        comment.createdAt >= since &&
        sameText(comment.body, row.body) &&
        !store.isClaimed(row.channelId, comment.externalId, id),
    );
    if (found) {
      store.settle(id, found);
      signal.changed();
      return true;
    }
    store.markUnsent(id, "unsure", "GitHub didn't confirm it, and it isn't on the issue.");
    return false;
  }

  // ── Fetching ────────────────────────────────────────────────────────────────────────────────

  /** Catches up on one channel. `whole` reads all of it, which also notices deleted comments. */
  sync(channelId: string, token: Secret, whole = false): Promise<void> {
    const key = `${channelId}:${whole ? "whole" : "new"}`;
    const running = this.#syncs.get(key);
    if (running) return running;
    const run = this.#sync(channelId, token, whole).finally(() => this.#syncs.delete(key));
    this.#syncs.set(key, run);
    return run;
  }

  async #sync(channelId: string, token: Secret, whole: boolean): Promise<void> {
    const { store, github, signal, now } = this.#options;
    const target = store.target(channelId);
    if (!target) return;
    if (target.source === "devnull") {
      await this.#syncDevNull(target, whole);
      return;
    }
    const startedAt = now();
    const since = whole || target.syncedAt === null ? null : target.syncedAt - OVERLAP_MS;
    const { thread, body, comments } = await github.fetchThread(
      token,
      target.repo,
      target.number,
      since,
    );
    let changed = false;
    for (const message of body ? [body, ...comments] : comments) {
      const { change } = store.receive(thread, message, { type: "fetched" });
      if (change === "new" || change === "updated" || change === "own") changed = true;
    }
    if (since === null && comments.length < MAX_COMMENTS) {
      const present = new Set(["body", ...comments.map((comment) => comment.externalId)]);
      if (store.forgetMissing(channelId, present, startedAt) > 0) changed = true;
    }
    store.markSynced(channelId, startedAt);
    if (changed) signal.changed();
  }

  async #syncDevNull(
    target: Extract<ChannelTarget, { source: "devnull" }>,
    whole: boolean,
  ): Promise<void> {
    const { store, devNull, signal, now } = this.#options;
    if (!devNull) return;
    const fresh = target.syncedAt !== null && now() - target.syncedAt < DEV_NULL_SYNC_MS;
    if (fresh && !whole) return;
    const startedAt = now();
    const { commits } = await devNull.fetchThread(target.root);
    // The bridge doesn't notice what is deleted on the site, so nothing is forgotten here either.
    const changes = commits.map(
      ({ path, message }) => store.receiveCommit(path, message, "fetched").change,
    );
    store.markSynced(target.id, startedAt);
    if (changes.some((change) => change === "new" || change === "own")) signal.changed();
  }

  /** Catches up on every open channel that hasn't been looked at for `maxAgeMs`. */
  async catchUp(token: Secret, maxAgeMs: number): Promise<void> {
    const { store, now, log } = this.#options;
    const due = store
      .openTargets()
      .filter((target) => target.syncedAt === null || now() - target.syncedAt >= maxAgeMs);
    const workers = Array.from({ length: CATCH_UP_AT_ONCE }, async () => {
      for (let target = due.shift(); target; target = due.shift()) {
        try {
          await this.sync(target.id, token);
        } catch (error) {
          // A sign-in that GitHub no longer takes fails the same way for every channel.
          if (error instanceof GitHubError && error.status === 401) throw error;
          log(`Couldn't catch up on ${threadLabel(target)}: ${describe(error)}`);
        }
      }
    });
    await Promise.all(workers);
  }
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refusal(error: GitHubError): string {
  if (error.status === 401) return "GitHub no longer takes your sign-in. Sign in again, then send.";
  if (error.status === 404) return "GitHub can't find this issue with your sign-in.";
  return `GitHub refused it: ${error.message}`;
}
