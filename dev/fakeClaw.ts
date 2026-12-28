/**
 * The part of claw that posts for agents, with the answers that `src/web/comment_passes.ts` in
 * dtinth/claw gives. Its other part, forwarding events, is `FakeWorld.#forward`.
 */
import { createHmac } from "node:crypto";
import { Hono } from "hono";
import type { FakeComment, FakeGitHub, FakeIssue } from "./fakeGitHub.ts";

const BOT = "dtinth-claw[bot]";
type Status = 200 | 201 | 400 | 401 | 422 | 500 | 503;

export class FakeClaw {
  readonly app = new Hono();
  /**
   * How the next comments go wrong, one after another. `lost_answer` posts the comment but answers
   * with an error, a number is claw's status.
   */
  readonly failures: ("lost_answer" | Status)[] = [];
  /** Passes that count, by their text. Clear it to cancel them all. */
  readonly passes = new Map<string, FakeIssue>();
  /** Repositories without claw's app. */
  readonly missing = new Set<string>();
  readonly requests: Record<string, unknown>[] = [];
  readonly #secret: string;
  readonly #now: () => number;

  constructor(github: FakeGitHub, options: { secret: string; now?: () => number }) {
    this.#secret = options.secret;
    this.#now = options.now ?? Date.now;
    const { app } = this;

    app.post("/api/passes", async (c) => {
      const raw = await c.req.text();
      if (!this.#signed("/api/passes", raw, c.req.header("x-hub-signature-256"))) {
        return c.json({ error: "invalid signature" }, 401);
      }
      if (c.req.header("authorization") !== `Bearer ${github.token}`) {
        return c.json({ error: "Bad credentials" }, 422);
      }
      const { repo, issue: number } = JSON.parse(raw) as { repo: string; issue: number };
      const issue = github.issues.find((other) => other.repo === repo && other.number === number);
      if (!issue || this.missing.has(repo)) {
        return c.json({ error: `the app isn't installed on ${repo}` }, 422);
      }
      const pass = `pass-${this.passes.size + 1}-${repo}#${number}`;
      this.passes.set(pass, issue);
      return c.json({ pass }, 201);
    });

    app.post("/api/passes/comments", async (c) => {
      const raw = await c.req.text();
      if (!this.#signed("/api/passes/comments", raw, c.req.header("x-hub-signature-256"))) {
        return c.json({ error: "invalid signature" }, 401);
      }
      const request = JSON.parse(raw) as { pass: string; body: string; since?: string };
      this.requests.push(request);
      const failure = this.failures.shift();
      if (typeof failure === "number") return c.json({ error: "Something is off" }, failure);
      const issue = this.passes.get(request.pass);
      if (!issue) return c.json({ error: "the pass isn't valid, or was cancelled" }, 401);
      const since = Date.parse(request.since ?? "") - 60_000;
      const there = issue.comments.find(
        (comment) =>
          comment.login === BOT && comment.createdAt >= since && comment.body === request.body,
      );
      if (there) return c.json(this.#view(issue, there), 200);
      const comment = github.comment(issue, BOT, request.body, { at: this.#now() });
      if (failure === "lost_answer") return c.json({ error: "GitHub didn't answer" }, 500);
      return c.json(this.#view(issue, comment), 201);
    });
  }

  /** Stands in for `fetch`. */
  readonly fetch: typeof fetch = async (input, init) => this.app.fetch(new Request(input, init));

  #signed(path: string, body: string, signature: string | undefined): boolean {
    const digest = createHmac("sha256", this.#secret).update(`${path}\n${body}`).digest("hex");
    return signature === `sha256=${digest}`;
  }

  #view = (issue: FakeIssue, comment: FakeComment) => ({
    id: comment.id,
    url: `https://github.com/${issue.repo}/issues/${issue.number}#issuecomment-${comment.id}`,
    author: comment.login,
    created_at: new Date(comment.createdAt).toISOString().replace(/\.\d+Z$/, "Z"),
  });
}
