/**
 * A GitHub small enough to run inside a test: one signed-in person, issues, comments, and the events
 * that claw would forward. It can also fail in the ways that matter to the hub.
 */
import { createHmac } from "node:crypto";
import { Hono } from "hono";

export interface FakeComment {
  id: number;
  login: string;
  app: string | null;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface FakeIssue {
  repo: string;
  number: number;
  title: string;
  login: string;
  body: string;
  pull: boolean;
  closed: boolean;
  private: boolean;
  createdAt: number;
  updatedAt: number;
  comments: FakeComment[];
}

export interface FakeEvent {
  name: string;
  body: string;
}

/**
 * How the next comment goes wrong. `lost_answer` keeps the comment but never answers, `no_answer`
 * loses both, and a number is GitHub's status.
 */
export type Failure = "lost_answer" | "no_answer" | number;

export class FakeGitHub {
  readonly issues: FakeIssue[] = [];
  readonly events: FakeEvent[] = [];
  readonly app = new Hono();
  /** Who signs in, and whose token this is. */
  login = "dtinth";
  token = "gho_fake";
  failNextComment: Failure | null = null;
  /** Holds back the next comment until this resolves. */
  holdNextComment: Promise<void> | null = null;
  requests: string[] = [];
  /** How far GitHub's clock is behind the hub's. */
  clockBehindMs = 0;
  onEvent: ((event: FakeEvent) => void) | null = null;
  #nextId = 1001;
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    const clock = options.now ?? Date.now;
    this.#now = () => clock() - this.clockBehindMs;
    this.#routes();
  }

  /** Stands in for `fetch`. */
  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    this.requests.push(`${request.method} ${new URL(request.url).pathname}`);
    const response = await this.app.fetch(request);
    if (response.headers.get("x-fake") === "no-answer") throw new TypeError("fetch failed");
    return response;
  };

  addIssue(issue: Partial<FakeIssue> & Pick<FakeIssue, "repo" | "number">): FakeIssue {
    const now = this.#now();
    const full: FakeIssue = {
      title: `Issue ${issue.number}`,
      login: "dtinth",
      body: "",
      pull: false,
      closed: false,
      private: false,
      createdAt: now,
      updatedAt: now,
      comments: [],
      ...issue,
    };
    this.issues.push(full);
    return full;
  }

  comment(
    issue: FakeIssue,
    login: string,
    body: string,
    options: { app?: string; at?: number; quiet?: boolean } = {},
  ): FakeComment {
    const at = options.at ?? this.#now();
    const comment: FakeComment = {
      id: this.#nextId++,
      login,
      app: options.app ?? null,
      body,
      createdAt: at,
      updatedAt: at,
    };
    issue.comments.push(comment);
    issue.updatedAt = Math.max(issue.updatedAt, at);
    if (!options.quiet) this.#emit(issue, "issue_comment", "created", login, { comment });
    return comment;
  }

  edit(issue: FakeIssue, comment: FakeComment, body: string, by = comment.login): void {
    comment.body = body;
    comment.updatedAt = issue.updatedAt = this.#now();
    this.#emit(issue, "issue_comment", "edited", by, { comment });
  }

  delete(issue: FakeIssue, comment: FakeComment, options: { quiet?: boolean } = {}): void {
    issue.comments = issue.comments.filter((other) => other !== comment);
    issue.updatedAt = this.#now();
    if (!options.quiet) this.#emit(issue, "issue_comment", "deleted", comment.login, { comment });
  }

  close(issue: FakeIssue, by = "dtinth"): void {
    issue.closed = true;
    issue.updatedAt = this.#now();
    this.#emit(issue, issue.pull ? "pull_request" : "issues", "closed", by, {});
  }

  #emit(
    issue: FakeIssue,
    name: string,
    action: string,
    sender: string,
    extra: { comment?: FakeComment },
  ): void {
    const key = name === "pull_request" ? "pull_request" : "issue";
    const event: FakeEvent = {
      name,
      body: JSON.stringify({
        action,
        [key]: this.#issueJson(issue),
        ...(extra.comment ? { comment: this.#commentJson(issue, extra.comment) } : {}),
        repository: this.#repoJson(issue),
        sender: this.#userJson(sender),
      }),
    };
    this.events.push(event);
    this.onEvent?.(event);
  }

  #userJson = (login: string) => ({ login, id: login.length * 1000, type: "User" });
  #repoJson = (issue: FakeIssue) => ({ full_name: issue.repo, private: issue.private });
  /** GitHub's times have no milliseconds. */
  #time = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
  #issueUrl = (issue: FakeIssue) =>
    `https://github.com/${issue.repo}/${issue.pull ? "pull" : "issues"}/${issue.number}`;

  #issueJson(issue: FakeIssue) {
    return {
      number: issue.number,
      title: issue.title,
      body: issue.body,
      state: issue.closed ? "closed" : "open",
      html_url: this.#issueUrl(issue),
      user: this.#userJson(issue.login),
      created_at: this.#time(issue.createdAt),
      updated_at: this.#time(issue.updatedAt),
      ...(issue.pull ? { pull_request: { merged_at: null } } : {}),
    };
  }

  #commentJson(issue: FakeIssue, comment: FakeComment) {
    return {
      id: comment.id,
      body: comment.body,
      html_url: `${this.#issueUrl(issue)}#issuecomment-${comment.id}`,
      user: this.#userJson(comment.login),
      created_at: this.#time(comment.createdAt),
      updated_at: this.#time(comment.updatedAt),
      performed_via_github_app: comment.app === null ? null : { slug: comment.app },
    };
  }

  #routes(): void {
    const { app } = this;
    app.get("/login/oauth/authorize", (c) => {
      const back = new URL(c.req.query("redirect_uri")!);
      back.searchParams.set("code", "code-from-github");
      back.searchParams.set("state", c.req.query("state")!);
      return c.redirect(back.toString());
    });
    app.post("/login/oauth/access_token", async (c) => {
      const body = await c.req.json<Record<string, string>>();
      return body["code"] === "code-from-github" && body["code_verifier"]
        ? c.json({ access_token: this.token, token_type: "bearer" })
        : c.json({ error: "bad_verification_code", error_description: "The code is incorrect." });
    });

    app.use("/user", (c, next) => this.#signedIn(c.req.header("authorization"), next));
    app.use("/repos/*", (c, next) => this.#signedIn(c.req.header("authorization"), next));
    app.get("/user", (c) => c.json(this.#userJson(this.login)));

    const find = (repo: string, number?: string) =>
      this.issues.find(
        (issue) =>
          issue.repo.toLowerCase() === repo.toLowerCase() &&
          (number === undefined || issue.number === Number(number)),
      );
    const nothing = { message: "Not Found" };
    app.get("/repos/:owner/:name", (c) => {
      const issue = find(`${c.req.param("owner")}/${c.req.param("name")}`);
      return issue ? c.json(this.#repoJson(issue)) : c.json(nothing, 404);
    });
    app.get("/repos/:owner/:name/issues/:number", (c) => {
      const issue = find(`${c.req.param("owner")}/${c.req.param("name")}`, c.req.param("number"));
      return issue ? c.json(this.#issueJson(issue)) : c.json(nothing, 404);
    });
    app.get("/repos/:owner/:name/issues/:number/comments", (c) => {
      const issue = find(`${c.req.param("owner")}/${c.req.param("name")}`, c.req.param("number"));
      if (!issue) return c.json(nothing, 404);
      const since = Date.parse(c.req.query("since") ?? "1970-01-01T00:00:00Z");
      const size = Number(c.req.query("per_page") ?? 30);
      const start = (Number(c.req.query("page") ?? 1) - 1) * size;
      const rows = issue.comments.filter((comment) => comment.updatedAt >= since);
      return c.json(rows.slice(start, start + size).map((row) => this.#commentJson(issue, row)));
    });
    app.post("/repos/:owner/:name/issues/:number/comments", async (c) => {
      const issue = find(`${c.req.param("owner")}/${c.req.param("name")}`, c.req.param("number"));
      const failure = this.failNextComment;
      const hold = this.holdNextComment;
      this.failNextComment = null;
      this.holdNextComment = null;
      await hold;
      if (typeof failure === "number") {
        return Response.json({ message: "Validation Failed" }, { status: failure });
      }
      if (failure === "no_answer") return c.body(null, 500, { "x-fake": "no-answer" });
      if (!issue) return c.json(nothing, 404);
      const { body } = await c.req.json<{ body: string }>();
      const comment = this.comment(issue, this.login, body);
      if (failure === "lost_answer") return c.body(null, 500, { "x-fake": "no-answer" });
      return c.json(this.#commentJson(issue, comment), 201);
    });
  }

  async #signedIn(header: string | undefined, next: () => Promise<void>) {
    if (header !== `Bearer ${this.token}`) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }
    await next();
    return undefined;
  }
}

/** Signs an event the way that GitHub and claw do. */
export function signEvent(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}
