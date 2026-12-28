/**
 * Holds the questions of listening sessions open, so that a message reaches them at once.
 *
 * Nothing is kept here that matters. A question that ends early, as during a deploy, is asked again.
 */
export type WhyEnded =
  /** Something changed that may concern the session. */
  | "news"
  | "quiet"
  /** The same session asks again from somewhere else. */
  | "elsewhere"
  /** Nobody waits for the answer any more. */
  | "gone";

export class Line {
  readonly #waiting = new Map<string, (why: WhyEnded) => void>();
  #closed = false;

  get closed(): boolean {
    return this.#closed;
  }

  /** Waits for news, for `ms` at most. `who` is whose question it is, and each has one. */
  wait(who: string, ms: number, signal: AbortSignal): Promise<WhyEnded> {
    this.#waiting.get(who)?.("elsewhere");
    return new Promise((resolve) => {
      const end = (why: WhyEnded) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", leave);
        if (this.#waiting.get(who) === end) this.#waiting.delete(who);
        resolve(why);
      };
      const leave = () => end("gone");
      const timer = setTimeout(() => end("quiet"), ms);
      if (signal.aborted) leave();
      else if (this.#closed) end("quiet");
      else {
        signal.addEventListener("abort", leave);
        this.#waiting.set(who, end);
      }
    });
  }

  /**
   * Has every session look again. There are a handful of them, so nobody works out which one it is.
   * They look after the caller is done, because it may be in the middle of saving.
   */
  ring(): void {
    queueMicrotask(() => {
      for (const end of this.#waiting.values()) end("news");
    });
  }

  /** Lets everyone go, so that the hub can stop. */
  close(): void {
    this.#closed = true;
    for (const end of this.#waiting.values()) end("quiet");
  }
}
