/**
 * Stands in for a session of Claude Code that has the mod loaded, and for claw and GitHub behind it.
 * It does what Claude Code's documentation says, which is all that is known without a real session.
 */
import { register } from "../mod/hooks/register.ts";
import type { Hook, ModEvent, Mods, RunResult } from "../mod/hooks/api.ts";

export interface FakeComment {
  id: number;
  user: { login: string };
  performed_via_github_app: { slug: string } | null;
  body: string;
  created_at: string;
  updated_at: string;
}

const START = Date.parse("2026-12-28T00:00:00Z");
const REPO = "dtinth/hub";
const STOPPED = "the session was stopped and nobody has sent input since";

/** One issue on GitHub, with a clock of its own. */
export class FakeIssue {
  comments: FakeComment[] = [];
  /** What claw says instead of doing anything. */
  refusal: string | null = null;
  #seconds = 0;
  readonly path = `repos/${REPO}/issues/2`;

  #now(): string {
    this.#seconds += 1;
    return new Date(START + this.#seconds * 1000).toISOString().replace(".000", "");
  }

  write(body: string, { login = "dtinth", app = null as string | null } = {}): FakeComment {
    const at = this.#now();
    const comment = {
      id: 8_000_000 + this.comments.length,
      user: { login },
      performed_via_github_app: app === null ? null : { slug: app },
      body,
      created_at: at,
      updated_at: at,
    };
    this.comments.push(comment);
    return comment;
  }

  edit(comment: FakeComment, body: string): void {
    comment.body = body;
    comment.updated_at = this.#now();
  }

  run(argv: readonly string[], stdin?: string): RunResult {
    const done = (stdout: unknown) => ({ exitCode: 0, stdout: JSON.stringify(stdout), stderr: "" });
    if (this.refusal !== null) return { exitCode: 1, stdout: "", stderr: `${this.refusal}\n` };
    const expected = ["claw", "exec", "--repo", REPO, "--", "gh", "api"];
    if (argv.slice(0, expected.length).join(" ") !== expected.join(" ")) {
      throw new Error(`Unexpected program: ${argv.join(" ")}`);
    }
    const url = new URL(argv[expected.length]!, "https://api.github.com/");
    if (url.pathname === `/${this.path}`) {
      return done({ updated_at: this.comments.at(-1)?.updated_at ?? "2026-12-28T00:00:00Z" });
    }
    if (url.pathname !== `/${this.path}/comments`) {
      return { exitCode: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" };
    }
    if (stdin !== undefined) {
      const { body } = JSON.parse(stdin) as { body: string };
      return done(this.write(body, { login: "dtinth-claw[bot]", app: "dtinth-claw" }));
    }
    const since = url.searchParams.get("since")!;
    return done(this.comments.filter((comment) => comment.updated_at >= since).slice(0, 100));
  }
}

/** One process of a session. Two of them with the same store are a session that was restarted. */
export class FakeSession {
  /** What Claude got to read, one entry for each turn. */
  turns: string[] = [];
  status: string | undefined;
  log: string[] = [];
  id: string;
  store: Map<string, unknown>;
  #issue: FakeIssue;
  #hooks: { event: string; only: Record<string, unknown>; hook: Hook }[] = [];
  #tick: () => void = () => {};
  #state: "idle" | "working" | "stopped" = "idle";
  #waiting: { text: string; answer: (result: { drop?: string }) => void }[] = [];

  constructor(issue: FakeIssue, { id = "one", store = new Map<string, unknown>() } = {}) {
    this.#issue = issue;
    this.id = id;
    this.store = store;
    register(
      (event: string, only: Record<string, unknown> | Hook, hook?: Hook) => {
        this.#hooks.push(
          typeof only === "function"
            ? { event, only: {}, hook: only }
            : { event, only, hook: hook! },
        );
      },
      { login: "dtinth", claw: "claw" },
    );
  }

  readonly #$: Mods = {
    clock: {
      every: (_ms, fn) => {
        this.#tick = fn;
        return { cancel: () => {} };
      },
    },
    command: { register: async () => {} },
    process: { run: async (argv, init) => this.#issue.run(argv, init?.stdin) },
    prompt: { submit: async ({ text }) => this.#submit(text) },
    session: { id: async () => this.id },
    store: {
      get: async (key) => structuredClone(this.store.get(key)),
      set: async (key, value) => void this.store.set(key, structuredClone(value)),
      delete: async (key) => void this.store.delete(key),
    },
    tool: { register: async () => {} },
    ui: {
      log: (text) => void this.log.push(text),
      status: (text) => {
        this.status = text;
      },
    },
  };

  async #submit(text: string): Promise<{ drop?: string }> {
    if (this.#state === "stopped") return { drop: STOPPED };
    if (this.#state === "working") {
      return new Promise((answer) => {
        this.#waiting.push({ text, answer });
      });
    }
    this.#begin(text);
    return {};
  }

  #begin(text: string): void {
    this.#state = "working";
    this.turns.push(text);
  }

  async #raise(name: string, event: ModEvent & Record<string, unknown> = {}): Promise<unknown> {
    const found = this.#hooks.find(
      ({ event: other, only }) =>
        other === name && Object.entries(only).every(([key, value]) => event[key] === value),
    );
    if (!found) throw new Error(`The mod has no hook for ${name}.`);
    return found.hook(this.#$, event, async () => ({}));
  }

  async start(): Promise<this> {
    await this.#raise("session.start");
    return this;
  }

  /** `/clear` and `/resume` go on in the same process, under another ID. */
  async becomes(id: string, source: "clear" | "resume"): Promise<void> {
    this.id = id;
    await this.#raise("classic.SessionStart", { source });
  }

  async hub(args = ""): Promise<string> {
    return ((await this.#raise("command.run", { command: "hub", args })) as { text: string }).text;
  }

  async answer(text: string): Promise<string> {
    const call = { tool: "mcp__hub-channel__answer", text };
    return ((await this.#raise("tool.call", call)) as { result: string }).result;
  }

  /** Lets the mod look once more. */
  async look(): Promise<void> {
    this.#tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  type(text: string): void {
    this.#begin(text);
  }

  async endTurn(): Promise<void> {
    this.#state = "idle";
    await this.#raise("turn.complete");
    const next = this.#waiting.shift();
    if (next) {
      this.#begin(next.text);
      next.answer({});
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** Esc: what waits is thrown away, and a mod can start nothing until the user types. */
  async stopTurn(): Promise<void> {
    this.#state = "stopped";
    for (const { answer } of this.#waiting.splice(0)) {
      answer({ drop: "the prompt was removed from the queue before it ran" });
    }
    await this.#raise("turn.complete");
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
