/**
 * Everything that knows about dev-null.sh, which the hub reaches only through dev-null-bridge.
 *
 * The bridge forwards this person's replies and the agents' posts, hands out whole threads, and
 * posts as the bot. It leaves out everyone else, apart from the commit that a thread starts at. The
 * hub can't post as this person, because that takes an SSH key that could also push code.
 *
 * The other side is `src/forward.ts` and `src/server.ts` in dtinth/dev-null-bridge. An answer in the
 * 400s means that nothing was posted. After anything else the post may be there, so the next request
 * says since when the hub has been trying, and the bridge looks before it posts.
 */
import { excerpt } from "../shared/text.ts";
import type { AuthorKind } from "../shared/types.ts";
import type { Config, DevNullConfig } from "./config.ts";
import type { IncomingMessage, ThreadInfo } from "./store.ts";
import { type Json, objectOr, stringOr } from "./unknown.ts";

/** What dev-null.sh takes. */
export const POST_LENGTH = { min: 3, max: 4000 } as const;

/** The bridge said no, so nothing was posted. */
export class BridgeError extends Error {
  override name = "BridgeError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The bridge didn't answer, or had a problem, so the outcome is unknown. */
export class BridgeUnclearError extends Error {
  override name = "BridgeUnclearError";
  /** Whether the bridge itself named a problem. It may then be one that doesn't pass. */
  readonly answered: boolean;
  constructor(message: string, answered: boolean) {
    super(message);
    this.answered = answered;
  }
}

/** A commit, with the IDs of those above it and its own, the topmost first. */
export interface PlacedCommit {
  path: string[];
  message: IncomingMessage;
}

export interface DevNull {
  /** A commit and what is under it. Reading it changes nothing on the bridge. */
  fetchThread(root: string): Promise<{ thread: ThreadInfo; commits: PlacedCommit[] }>;
  /** Posts as the bot, under a commit. `since` is the time of the first try, once there was one. */
  post(answer: {
    agent: string;
    replyTo: string;
    text: string;
    since: number | null;
  }): Promise<IncomingMessage>;
}

type Who = Pick<Config, "allowedLogin">;

/** An agent's post carries the name it was posted under, whatever account the bot has. */
function kindOf(who: Who, author: string, postedBy: unknown): AuthorKind {
  if (typeof postedBy === "string") return "agent";
  return author.toLowerCase() === who.allowedLogin.toLowerCase() ? "me" : "other";
}

function readCommit(who: Who, commit: Json): IncomingMessage | null {
  const id = stringOr(commit["id"]);
  const createdAt = Date.parse(stringOr(commit["created_at"]));
  if (id === "" || Number.isNaN(createdAt)) return null;
  const author = stringOr(commit["author"]);
  const images = commit["images"];
  return {
    externalId: id,
    author,
    authorKind: kindOf(who, author, commit["posted_by"]),
    // Null for a post from before the bridge kept its text.
    body: stringOr(commit["body"]),
    images: Array.isArray(images) ? images.filter((url) => typeof url === "string") : [],
    url: stringOr(commit["html_url"]),
    createdAt,
    updatedAt: createdAt,
  };
}

/** Reads what the bridge forwards. Null for anything that the hub has no use for. */
export function readCommitEvent(who: Who, payload: unknown): PlacedCommit | null {
  const event = objectOr(payload);
  const commit = objectOr(event?.["commit"]);
  const above = event?.["ancestors"];
  if (event?.["type"] !== "commit" || !commit || !Array.isArray(above)) return null;
  const message = readCommit(who, commit);
  if (!message) return null;
  return {
    path: [...above.filter((id) => typeof id === "string"), message.externalId],
    message,
  };
}

export function createDevNull(
  config: DevNullConfig & Who,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): DevNull {
  const send = options.fetch ?? fetch;
  // The bridge runs dev-null.sh's own script to post, which takes a few seconds.
  const timeoutMs = options.timeoutMs ?? 30_000;

  async function request(path: string, form?: FormData): Promise<Json> {
    let response: Response;
    let answer: string;
    try {
      response = await send(config.bridgeUrl + path, {
        method: form ? "POST" : "GET",
        headers: { authorization: `Bearer ${config.token.reveal()}` },
        ...(form ? { body: form } : {}),
        // A redirect would take the token to another address.
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      answer = await response.text();
    } catch {
      throw new BridgeUnclearError("The dev-null.sh bridge didn't answer.", false);
    }
    let data = null;
    try {
      data = objectOr(JSON.parse(answer));
    } catch {
      // Whatever this is, the bridge didn't write it.
    }
    const problem = stringOr(data?.["error"]);
    if (response.status >= 400 && response.status < 500 && problem !== "") {
      throw new BridgeError(response.status, problem);
    }
    if (!response.ok || data === null) {
      throw new BridgeUnclearError(
        `The dev-null.sh bridge had a problem (${response.status}). ${problem}`.trim(),
        problem !== "",
      );
    }
    return data;
  }

  return {
    async fetchThread(root) {
      const data = await request(`/api/thread?commit=${encodeURIComponent(root)}`);
      const rows = Array.isArray(data["commits"]) ? data["commits"] : [];
      const paths = new Map<string, string[]>();
      const commits = rows.flatMap((row): PlacedCommit[] => {
        const commit = objectOr(row);
        const message = commit && readCommit(config, commit);
        if (!message) return [];
        // They come in the order of time, so whatever is above a commit is known by now.
        const path = [...(paths.get(stringOr(commit["parent_id"])) ?? []), message.externalId];
        paths.set(message.externalId, path);
        return [{ path, message }];
      });
      const first = commits[0]?.message;
      if (first?.externalId !== root) {
        throw new BridgeUnclearError("The dev-null.sh bridge's answer made no sense.", true);
      }
      return {
        thread: {
          source: "devnull",
          root,
          kind: null,
          title: excerpt(first.body, 100),
          url: first.url,
          state: "open",
          private: false,
          updatedAt: first.createdAt,
        },
        commits,
      };
    },

    async post({ agent, replyTo, text, since }) {
      const form = new FormData();
      form.set("name", agent);
      form.set("commit", replyTo);
      form.set("text", text);
      if (since !== null) form.set("since", new Date(since).toISOString());
      const data = await request("/api/reply", form);
      const message = readCommit(config, {
        ...data,
        html_url: data["url"],
        body: text,
        posted_by: agent,
      });
      if (!message) {
        throw new BridgeUnclearError("The dev-null.sh bridge's answer made no sense.", true);
      }
      return message;
    },
  };
}
