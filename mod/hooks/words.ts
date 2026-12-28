/** What the hub says to a session, and what the session keeps. Nothing in here asks for anything. */

export interface Done {
  id: string;
  result: "rung" | "later";
  problem?: string;
}

/** How this session gets into the hub. The token goes only to the hub that it came from. */
export interface Tie {
  hub: string;
  token: string;
  /** The session's name in the hub, once this person has approved the code. */
  agent: string | null;
  /** Set until then. */
  code: string | null;
  /** What the hub hasn't heard yet about the last message. */
  done: Done | null;
}

export type Answer =
  | { state: "asking" }
  | { state: "elsewhere" }
  | { state: "paired"; agent: string; call: { id: string; text: string } | null };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const textOr = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** Throws when it isn't the hub that answers, but a proxy in front of it. */
export function readJson(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) throw new TypeError("That isn't the hub's answer.");
  return value;
}

export function readAnswer(value: Record<string, unknown>): Answer {
  const { state, agent, call } = value;
  if (state === "asking" || state === "elsewhere") return { state };
  if (state !== "paired" || typeof agent !== "string") {
    throw new TypeError("That isn't the hub's answer.");
  }
  if (!isObject(call)) return { state, agent, call: null };
  const id = textOr(call["id"]);
  const text = textOr(call["text"]);
  return { state, agent, call: id === null || text === null ? null : { id, text } };
}

/** Reads what an earlier process of this session kept. */
export function readTie(value: unknown): Tie | null {
  if (!isObject(value)) return null;
  const hub = textOr(value["hub"]);
  const token = textOr(value["token"]);
  if (hub === null || token === null) return null;
  const done = value["done"];
  const id = isObject(done) ? textOr(done["id"]) : null;
  return {
    hub,
    token,
    agent: textOr(value["agent"]),
    code: textOr(value["code"]),
    done: id === null ? null : { id, result: "rung" },
  };
}

/** The hub's address without anything after the host. Plain HTTP would show the token to the network. */
export function hubAddress(typed: string): string | null {
  const [, address, scheme, host] =
    /^((https?):\/\/([\w.-]+|\[::1\])(?::\d+)?)\/?$/.exec(typed.trim()) ?? [];
  if (address === undefined) return null;
  const here = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  return scheme === "https" || here ? address : null;
}
