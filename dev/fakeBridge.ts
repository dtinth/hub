/**
 * dev-null.sh and dev-null-bridge in one, with the answers that `src/server.ts` and `src/forward.ts`
 * in dtinth/dev-null-bridge give.
 */
import { createHmac } from "node:crypto";
import { Hono } from "hono";

type Status = 400 | 401 | 422 | 500 | 502;

export interface FakeCommit {
  id: string;
  parentId: string | null;
  author: string;
  body: string;
  images: string[];
  createdAt: number;
  postedBy: string | null;
}

export interface ForwardedCommit {
  body: string;
  signature: string;
}

export class FakeBridge {
  readonly app = new Hono();
  readonly commits: FakeCommit[] = [];
  /** What the bridge has forwarded, for a test to hand to the hub. */
  readonly events: ForwardedCommit[] = [];
  /** Called for each of them, for a hub that runs by itself. */
  onEvent: ((event: ForwardedCommit) => void) | null = null;
  /** How the next posts go wrong. `lost_answer` posts, but answers with an error. */
  readonly failures: ("lost_answer" | "no_answer" | Status)[] = [];
  readonly requests: Record<string, string>[] = [];
  /** How often a whole thread was asked for. */
  reads = 0;
  readonly token: string;
  readonly secret: string;
  url = "https://dev-null.sh";
  #count = 0;
  readonly #now: () => number;

  constructor(options: { token: string; secret: string; now?: () => number }) {
    this.token = options.token;
    this.secret = options.secret;
    this.#now = options.now ?? Date.now;
    const { app } = this;

    app.use(async (c, next) => {
      if (c.req.header("authorization") === `Bearer ${this.token}`) return next();
      return c.json({ error: "Not logged in, or the token was revoked." }, 401);
    });

    app.get("/api/thread", (c) => {
      this.reads += 1;
      const root = this.commits.find(({ id }) => id === c.req.query("commit"));
      if (!root) return c.json({ error: "There is no public commit with that ID." }, 404);
      const isUnder = (commit: FakeCommit): boolean =>
        this.#ancestors(commit).includes(root.id) && this.#isStored(commit);
      const commits = [root, ...this.commits.filter(isUnder)];
      return c.json({ commits: commits.map((commit) => this.#view(commit)), warning: null });
    });

    app.post("/api/reply", async (c) => {
      const form = Object.fromEntries(
        [...(await c.req.formData())].map(([name, value]) => [
          name,
          typeof value === "string" ? value : value.name,
        ]),
      );
      this.requests.push(form);
      const failure = this.failures.shift();
      if (failure === "no_answer") throw new Error("connection reset");
      if (typeof failure === "number") return c.json({ error: "Something is off." }, failure);
      const text = form["text"] ?? "";
      const since = Date.parse(form["since"] ?? "") - 60_000;
      const there = this.commits.find(
        (commit) =>
          commit.postedBy !== null &&
          commit.parentId === form["commit"] &&
          commit.body === text &&
          commit.createdAt >= since,
      );
      const commit =
        there ?? this.#add(form["commit"]!, "dtinth-bot", text, { postedBy: form["name"]! });
      if (failure === "lost_answer") return c.json({ error: "The script failed (1)." }, 500);
      const { id, html_url, author, created_at } = this.#view(commit);
      return c.json({ id, url: html_url, author, created_at });
    });
  }

  /** Stands in for `fetch`. */
  readonly fetch: typeof fetch = async (input, init) => {
    const lost = this.failures[0] === "no_answer";
    const response = await this.app.fetch(new Request(input, init));
    if (lost) throw new TypeError("fetch failed");
    return response;
  };

  /** Somebody commits on the site. The bridge forwards replies of this person's, and agents' posts. */
  say(
    parent: FakeCommit | null,
    author: string,
    body: string,
    more: { at?: number; images?: string[]; postedBy?: string; quiet?: boolean } = {},
  ): FakeCommit {
    return this.#add(parent?.id ?? null, author, body, more);
  }

  #add(
    parentId: string | null,
    author: string,
    body: string,
    more: { at?: number; images?: string[]; postedBy?: string; quiet?: boolean },
  ): FakeCommit {
    this.#count += 1;
    const commit: FakeCommit = {
      id: `019b0000-0000-7000-8000-${this.#count.toString(16).padStart(12, "0")}`,
      parentId,
      author,
      body,
      images: more.images ?? [],
      createdAt: more.at ?? this.#now(),
      postedBy: more.postedBy ?? null,
    };
    this.commits.push(commit);
    if (parentId !== null && this.#isStored(commit) && !more.quiet) this.forward(commit);
    return commit;
  }

  forward(commit: FakeCommit): void {
    const body = JSON.stringify({
      type: "commit",
      commit: this.#view(commit),
      ancestors: this.#ancestors(commit),
    });
    const digest = createHmac("sha256", this.secret).update(body).digest("hex");
    const event = { body, signature: `sha256=${digest}` };
    if (this.onEvent) this.onEvent(event);
    else this.events.push(event);
  }

  /** The bridge never stores what strangers write. */
  #isStored(commit: FakeCommit): boolean {
    return commit.author === "dtinth" || commit.postedBy !== null;
  }

  /** The IDs above a commit, topmost first, up to the first one that the bridge doesn't know. */
  #ancestors(commit: FakeCommit): string[] {
    if (commit.parentId === null) return [];
    const parent = this.commits.find(({ id }) => id === commit.parentId);
    const above = parent && this.#isStored(parent) ? this.#ancestors(parent) : [];
    return [...above, commit.parentId];
  }

  #view = (commit: FakeCommit) => ({
    id: commit.id,
    short_hash: commit.id.slice(-7),
    parent_id: commit.parentId,
    author: commit.author,
    body: commit.body,
    images: commit.images,
    html_url: `${this.url}/@${commit.author}/commits/${commit.id}`,
    created_at: new Date(commit.createdAt).toISOString(),
    posted_by: commit.postedBy,
  });
}
