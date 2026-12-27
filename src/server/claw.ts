/**
 * Has claw post what an agent answered, as the bot.
 *
 * The hub can't post as the bot itself, and an agent's own permission for a repository ends after a
 * while. So claw gives the hub a pass for each channel's issue. A pass allows comments on that one
 * issue, nothing else, and never expires.
 *
 * The other side is `src/web/comment_passes.ts` in dtinth/claw. An answer in the 400s means that
 * nothing was posted. After anything else the comment may be there, so the next request says since
 * when the hub has been trying, and claw looks before it posts.
 */
import type { Config } from "./config.ts";
import { Secret } from "./secret.ts";
import { signHubRequest } from "./signature.ts";
import type { IncomingMessage } from "./store.ts";
import { objectOr, stringOr } from "./unknown.ts";

/** claw said no, so nothing was posted. */
export class ClawError extends Error {
  override name = "ClawError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** claw didn't answer, or had a problem of its own, so the outcome is unknown. */
export class ClawUnclearError extends Error {
  override name = "ClawUnclearError";
}

export interface Claw {
  /** Gets a pass for one issue. `token` is this person's GitHub sign-in, which proves who asks. */
  makePass(token: Secret, repo: string, number: number): Promise<Secret>;
  /** Posts a comment. `since` is the time of the first try, once there has been one. */
  postComment(pass: Secret, body: string, since: number | null): Promise<IncomingMessage>;
}

/** The hub's file has to keep a pass as it is, because claw keeps none. */
export function passForFile(pass: Secret): string {
  return pass.reveal();
}

export function createClaw(
  config: Pick<Config, "eventSecret"> & { clawUrl: string },
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Claw {
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  async function post(path: string, content: unknown, bearer?: Secret) {
    const body = JSON.stringify(content);
    let response: Response;
    let answer: string;
    try {
      response = await send(config.clawUrl + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signHubRequest(config.eventSecret, path, body),
          ...(bearer ? { authorization: `Bearer ${bearer.reveal()}` } : {}),
        },
        body,
        // A redirect would take the sign-in to another address.
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      answer = await response.text();
    } catch {
      throw new ClawUnclearError("claw didn't answer.");
    }
    let data = null;
    try {
      data = objectOr(JSON.parse(answer));
    } catch {
      // Whatever this is, claw didn't write it.
    }
    const problem = stringOr(data?.["error"]);
    if (response.status >= 400 && response.status < 500 && problem !== "") {
      throw new ClawError(response.status, problem);
    }
    if (!response.ok || data === null) {
      throw new ClawUnclearError(`claw had a problem (${response.status}). ${problem}`.trim());
    }
    return data;
  }

  return {
    async makePass(token, repo, number) {
      const data = await post("/api/passes", { repo, issue: number }, token);
      const pass = stringOr(data["pass"]);
      if (pass === "") throw new ClawUnclearError("claw's answer made no sense.");
      return new Secret(pass);
    },

    async postComment(pass, body, since) {
      const data = await post("/api/passes/comments", {
        pass: pass.reveal(),
        body,
        ...(since === null ? {} : { since: new Date(since).toISOString() }),
      });
      const { id, url, author } = data;
      const createdAt = Date.parse(stringOr(data["created_at"]));
      if (typeof id !== "number" || Number.isNaN(createdAt)) {
        throw new ClawUnclearError("claw's answer made no sense.");
      }
      return {
        externalId: String(id),
        author: stringOr(author),
        authorKind: "agent",
        body,
        url: stringOr(url),
        createdAt,
        updatedAt: createdAt,
      };
    },
  };
}
