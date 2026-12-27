/** The program's one loop: ask the hub for calls, wake the sessions, and say how it went. */
import { ASK_EVERY_MS, type Call, type Done } from "../shared/calls.ts";
import type { Claude, SignIn } from "./claude.ts";
import type { Hub } from "./hub.ts";
import type { Listener } from "./listener.ts";

/** Asking Claude Code about its sign-in starts a program, so not every minute. */
const CHECK_SIGN_IN_MS = 10 * 60_000;

export interface BoxOptions {
  hub: Hub;
  claude: Claude;
  listener: Listener;
  host: string;
  cloud: boolean;
  log: (message: string) => void;
  now?: () => number;
}

export class Box {
  readonly #options: BoxOptions;
  readonly #now: () => number;
  /** Outcomes that the hub hasn't heard yet. If they get lost, it only calls once more. */
  #done: Done[] = [];
  readonly #waking = new Map<string, Promise<void>>();
  #signIn: SignIn = { signedIn: null, endsAt: null };
  #signInCheckedAt: number | null = null;
  #asking: Promise<void> | null = null;
  #askAgain = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #stopped = false;
  #trouble = "";

  constructor(options: BoxOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    this.#timer = setInterval(() => void this.ask(), ASK_EVERY_MS);
    void this.ask();
  }

  /** Lets the calls in hand finish and tells the hub about them. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#options.listener.stop();
    await this.#asking;
    await Promise.all(this.#waking.values());
    if (this.#done.length > 0) await this.#askOnce();
  }

  /** Asks now. Questions that come while one is on its way become one more after it. */
  ask(): Promise<void> {
    this.#askAgain = true;
    this.#asking ??= this.#askWhileNeeded();
    return this.#asking;
  }

  async #askWhileNeeded(): Promise<void> {
    while (this.#askAgain && !this.#stopped) {
      this.#askAgain = false;
      await this.#askOnce();
    }
    // In the same step as the look above, so that no question can slip in between and get lost.
    this.#asking = null;
  }

  async #askOnce(): Promise<void> {
    const { hub, listener, host, cloud, log } = this.#options;
    await this.#checkSignIn();
    const done = [...this.#done];
    try {
      const answer = await hub.ask({
        host,
        cloud,
        signedIn: this.#signIn.signedIn,
        signInEndsAt: this.#signIn.endsAt,
        wantsCalls: !this.#stopped,
        done,
      });
      this.#done = this.#done.filter((entry) => !done.includes(entry));
      if (this.#trouble !== "") log("The hub answers again.");
      this.#trouble = "";
      if (this.#stopped) return;
      listener.keep(answer.sockudo);
      for (const call of answer.calls) this.#take(call);
    } catch (error) {
      const trouble = error instanceof Error ? error.message : String(error);
      if (trouble !== this.#trouble) log(trouble);
      this.#trouble = trouble;
    }
  }

  async #checkSignIn(): Promise<void> {
    const checked = this.#signInCheckedAt;
    // Once it is gone, look each time, so that a new sign-in counts right away.
    const enough = this.#signIn.signedIn !== false;
    if (checked !== null && enough && this.#now() - checked < CHECK_SIGN_IN_MS) return;
    const before = this.#signIn.signedIn;
    this.#signIn = await this.#options.claude.signIn();
    this.#signInCheckedAt = this.#now();
    if (this.#signIn.signedIn === false && before !== false) {
      this.#options.log("Claude Code isn't signed in here. Run: claude auth login");
    }
  }

  #take(call: Call): void {
    if (this.#waking.has(call.id)) return;
    const { claude, log } = this.#options;
    const waking = (async () => {
      const outcome = await claude.wake(call);
      this.#done.push({ id: call.id, ...outcome });
      if (outcome.result === "rung") log(`Woke ${call.agent}.`);
      else {
        log(`Couldn't wake ${call.agent}: ${outcome.problem}`);
        // The reason may be the sign-in.
        this.#signInCheckedAt = null;
      }
      this.#waking.delete(call.id);
      void this.ask();
    })();
    this.#waking.set(call.id, waking);
  }
}
