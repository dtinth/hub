/** Talks to the hub, with the token that this box got when it was paired. */
import type { BoxAnswer, BoxReport } from "../shared/calls.ts";
import type { PairingOffer } from "../shared/sessions.ts";

export interface Hub {
  /** Says how this box is and how its calls went, and brings the calls that wait for it. */
  ask(report: BoxReport): Promise<BoxAnswer>;
  /** Gets the proof that lets this box listen to the hub's signal. */
  authorize(socketId: string): Promise<string>;
}

const TIMEOUT_MS = 20_000;

/** The hub doesn't know the token. Until this person approves the code, that is how it is. */
export class NotPaired extends Error {}

async function post<T>(url: string, path: string, key: string | null, body: unknown): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${url}${path}`, {
      method: "POST",
      headers: {
        ...(key === null ? {} : { authorization: `Bearer ${key}` }),
        "content-type": "application/json",
        "user-agent": "hub-box",
      },
      body: JSON.stringify(body),
      // A redirect would take the token to another address.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    throw new Error("The hub isn't answering.");
  }
  if (response.status === 401) {
    throw new NotPaired("The hub doesn't know this box any more. Run setup again.");
  }
  if (!response.ok) throw new Error(`The hub said no (${response.status}).`);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("Something other than the hub is answering at that address.");
  }
}

/** Asks for a code that this person can approve on the hub's page. */
export function askToPair(url: string, host: string): Promise<PairingOffer> {
  return post<PairingOffer>(url, "/session/ask", null, { kind: "box", box: host });
}

export function createHub(url: string, key: string): Hub {
  return {
    ask: (report) => post<BoxAnswer>(url, "/box/calls", key, report),
    authorize: async (socketId) =>
      (await post<{ auth: string }>(url, "/box/listen", key, { socketId })).auth,
  };
}
