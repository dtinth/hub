/** Talks to the hub, with the box's key. */
import type { BoxAnswer, BoxReport } from "../shared/calls.ts";

export interface Hub {
  /** Says how this box is and how its calls went, and brings the calls that wait for it. */
  ask(report: BoxReport): Promise<BoxAnswer>;
  /** Gets the proof that lets this box listen to the hub's signal. */
  authorize(socketId: string): Promise<string>;
}

const TIMEOUT_MS = 20_000;

export function createHub(url: string, key: string): Hub {
  async function post<T>(path: string, body: unknown): Promise<T> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${url}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
          "user-agent": "hub-box",
        },
        body: JSON.stringify(body),
        // A redirect would take the key to another address.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch {
      throw new Error("The hub isn't answering.");
    }
    if (response.status === 401) {
      throw new Error("The hub doesn't know this key. Make a new one on its page, and run setup.");
    }
    if (!response.ok) throw new Error(`The hub said no (${response.status}).`);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error("Something other than the hub is answering at that address.");
    }
  }

  return {
    ask: (report) => post<BoxAnswer>("/box/calls", report),
    authorize: async (socketId) => (await post<{ auth: string }>("/box/listen", { socketId })).auth,
  };
}
