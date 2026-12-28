/**
 * Stands in for a session of Claude Code that has the mod loaded. It does what Claude Code's
 * documentation says, which is all that is known without a real session.
 */
import type { Hook, ModEvent, Mods } from "../mod/hooks/api.ts";

type Register = (typeof import("../mod/hooks/register.ts"))["register"];
type Request = (path: string, init: RequestInit) => Response | Promise<Response>;

const STOPPED = "the session was stopped and nobody has sent input since";

/** One process of a session. Two of them with the same store are a session that was restarted. */
export class FakeSession {
  /** What Claude got to read, one entry for each turn. */
  turns: string[] = [];
  status: string | undefined;
  log: string[] = [];
  id: string;
  readonly store: Map<string, unknown>;
  /** How many questions the mod has asked the hub. */
  requests = 0;
  readonly #request: Request;
  readonly #hub: string;
  readonly #hooks: { event: string; only: Record<string, unknown>; hook: Hook }[] = [];
  readonly #open = new Set<AbortController>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #tick: () => void = () => {};
  #tickMs = 1000;
  #state: "idle" | "working" | "stopped" = "idle";
  #waiting: { text: string; answer: (result: { drop?: string }) => void }[] = [];

  /** `register` has to come from a fresh copy of the mod, because a process has its own. */
  constructor(options: {
    register: Register;
    id: string;
    request: Request;
    hub?: string;
    store?: Map<string, unknown>;
  }) {
    this.id = options.id;
    this.#request = options.request;
    this.#hub = options.hub ?? "https://hub.test";
    this.store = options.store ?? new Map<string, unknown>();
    options.register(
      (event: string, only: Record<string, unknown> | Hook, hook?: Hook) => {
        this.#hooks.push(
          typeof only === "function"
            ? { event, only: {}, hook: only }
            : { event, only, hook: hook! },
        );
      },
      { hub: this.#hub },
    );
  }

  readonly #$: Mods = {
    clock: {
      every: (ms, fn) => {
        this.#tick = fn;
        this.#tickMs = ms;
        return { cancel: () => {} };
      },
    },
    command: { register: async () => {} },
    http: { fetch: (url, init) => this.#fetch(url, init) },
    process: { run: async () => ({ stdout: "homelab\n" }) },
    prompt: { submit: async ({ text }) => this.#submit(text) },
    session: { id: async () => this.id, cwd: async () => "/home/dtinth/w/hub" },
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

  async #fetch(url: string, init: Parameters<Mods["http"]["fetch"]>[1]) {
    if (!url.startsWith(`${this.#hub}/`)) throw new Error(`Unexpected address: ${url}`);
    this.requests += 1;
    const abort = new AbortController();
    this.#open.add(abort);
    try {
      const { method, headers, body } = init;
      const answer = this.#request(url.slice(this.#hub.length), {
        method,
        headers,
        body,
        signal: abort.signal,
      });
      const response = await answer;
      return { status: response.status, ok: response.ok, text: await response.text() };
    } finally {
      this.#open.delete(abort);
    }
  }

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

  /** From here on, time passes by itself. */
  live(): this {
    this.#timer = setInterval(() => this.#tick(), this.#tickMs / 10);
    return this;
  }

  /** The process ends, and its open question with it. */
  stop(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    for (const abort of this.#open) abort.abort();
  }

  /** `/clear` and `/resume` go on in the same process, under another ID. */
  async becomes(id: string, source: "clear" | "resume"): Promise<void> {
    this.id = id;
    await this.#raise("classic.SessionStart", { source });
  }

  async hub(args = ""): Promise<string> {
    return ((await this.#raise("command.run", { command: "hub", args })) as { text: string }).text;
  }

  async tool(name: "answer" | "read", args: Record<string, unknown> = {}): Promise<string> {
    const call = { tool: `mcp__hub-channel__${name}`, ...args };
    return ((await this.#raise("tool.call", call)) as { result: string }).result;
  }

  async pass(seconds: number): Promise<void> {
    for (let second = 0; second < seconds; second++) {
      this.#tick();
      for (let turn = 0; turn < 10; turn++) await new Promise((next) => setImmediate(next));
    }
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
  }

  /** Esc: what waits is thrown away, and a mod can start nothing until the user types. */
  async stopTurn(): Promise<void> {
    this.#state = "stopped";
    for (const { answer } of this.#waiting.splice(0)) {
      answer({ drop: "the prompt was removed from the queue before it ran" });
    }
    await this.#raise("turn.complete");
  }
}
