/** Everything that knows what GitHub's data looks like: its API, its sign-in and its events. */
import type { AuthorKind } from "../shared/types.ts";
import type { Config } from "./config.ts";
import { Secret } from "./secret.ts";
import type { IncomingMessage, Occasion, ThreadInfo } from "./store.ts";
import { type Json, objectOr, stringOr } from "./unknown.ts";

/** GitHub said no. `status` is its answer. */
export class GitHubError extends Error {
  override name = "GitHubError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** GitHub didn't answer, or answered with an error of its own, so the outcome is unknown. */
export class GitHubUnclearError extends Error {
  override name = "GitHubUnclearError";
}

// ── Reading GitHub's data ─────────────────────────────────────────────────────────────────────

const when = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
};

export interface Who {
  allowedLogin: string;
  agentLogins: string[];
  ownApps: string[];
}

/**
 * Who a comment really comes from. "The author is dtinth" isn't enough, because Claude's own GitHub
 * connection posts in this person's name. GitHub names the app that did it, so those count as an
 * agent's.
 */
export function kindOf(who: Who, login: string, app: string | null): AuthorKind {
  const name = login.toLowerCase();
  if (name === who.allowedLogin.toLowerCase()) {
    return app === null || who.ownApps.includes(app.toLowerCase()) ? "me" : "agent";
  }
  return who.agentLogins.includes(name) ? "agent" : "other";
}

function readMessage(
  who: Who,
  source: Json,
  externalId: string,
  updatedAt: number | null,
): IncomingMessage | null {
  const createdAt = when(source["created_at"]);
  if (createdAt === null) return null;
  // GitHub shows a deleted account as "ghost" and sends no user for it.
  const author = stringOr(objectOr(source["user"])?.["login"]) || "ghost";
  const app = stringOr(objectOr(source["performed_via_github_app"])?.["slug"]) || null;
  return {
    externalId,
    author,
    authorKind: kindOf(who, author, app),
    body: stringOr(source["body"]),
    url: stringOr(source["html_url"]),
    createdAt,
    updatedAt: updatedAt ?? createdAt,
  };
}

export function readComment(who: Who, comment: Json): IncomingMessage | null {
  const id = comment["id"];
  if (typeof id !== "number") return null;
  return readMessage(who, comment, String(id), when(comment["updated_at"]));
}

/**
 * The text of the issue itself, as the first message. GitHub gives no time for its last edit, so
 * the issue's own "last changed" time stands in for it.
 */
export function readIssueBody(who: Who, issue: Json): IncomingMessage | null {
  return readMessage(who, issue, "body", when(issue["updated_at"]));
}

/** `issue` may be an issue, or a pull request in either of the two shapes that GitHub uses. */
export function readThread(repo: string, isPrivate: boolean, issue: Json): ThreadInfo | null {
  const number = issue["number"];
  const updatedAt = when(issue["updated_at"]);
  if (typeof number !== "number" || updatedAt === null || repo === "") return null;
  const asPull = objectOr(issue["pull_request"]);
  const isPull = asPull !== null || "merged_at" in issue;
  const merged = Boolean(asPull?.["merged_at"] ?? issue["merged_at"]);
  return {
    source: "github",
    repo,
    number,
    kind: isPull ? "pull" : "issue",
    title: stringOr(issue["title"]),
    url: stringOr(issue["html_url"]),
    state: merged ? "merged" : issue["state"] === "closed" ? "closed" : "open",
    private: isPrivate,
    updatedAt,
  };
}

// ── Events ────────────────────────────────────────────────────────────────────────────────────

export type GitHubNews =
  | { type: "message"; thread: ThreadInfo; message: IncomingMessage; occasion: Occasion }
  | { type: "deleted"; thread: ThreadInfo; message: IncomingMessage }
  | { type: "thread"; thread: ThreadInfo };

/** Reads one webhook event. Null for the many kinds that the hub has no use for. */
export function readEvent(who: Who, name: string, payload: unknown): GitHubNews | null {
  const event = objectOr(payload);
  const repository = objectOr(event?.["repository"]);
  if (!event || !repository) return null;
  const action = stringOr(event["action"]);
  const sender = stringOr(objectOr(event["sender"])?.["login"]);
  const editor = { login: sender, kind: kindOf(who, sender, null) };
  const source = objectOr(event["issue"]) ?? objectOr(event["pull_request"]);
  if (!source) return null;
  const thread = readThread(
    stringOr(repository["full_name"]),
    repository["private"] === true,
    source,
  );
  if (!thread) return null;

  if (name === "issue_comment") {
    const comment = objectOr(event["comment"]);
    const message = comment && readComment(who, comment);
    if (!message) return null;
    if (action === "deleted") return { type: "deleted", thread, message };
    if (action === "edited") {
      return { type: "message", thread, message, occasion: { type: "edited", editor } };
    }
    if (action === "created") {
      return { type: "message", thread, message, occasion: { type: "created" } };
    }
    return { type: "thread", thread };
  }
  if (name === "issues" || name === "pull_request") {
    const bodyChanged = objectOr(objectOr(event["changes"])?.["body"]) !== null;
    if (action === "opened" || (action === "edited" && bodyChanged)) {
      const message = readIssueBody(who, source);
      if (!message) return null;
      const occasion: Occasion =
        action === "opened" ? { type: "created" } : { type: "edited", editor };
      return { type: "message", thread, message, occasion };
    }
    return { type: "thread", thread };
  }
  return null;
}

// ── API ───────────────────────────────────────────────────────────────────────────────────────

export interface FetchedThread {
  thread: ThreadInfo;
  body: IncomingMessage | null;
  comments: IncomingMessage[];
}

export interface GitHubApi {
  authorizeUrl(params: { state: string; challenge: string; redirectUri: string }): string;
  exchangeCode(params: { code: string; verifier: string; redirectUri: string }): Promise<Secret>;
  login(token: Secret): Promise<string>;
  /** The issue and its comments, or only the comments changed since a time. */
  fetchThread(
    token: Secret,
    repo: string,
    number: number,
    since: number | null,
  ): Promise<FetchedThread>;
  /** Only the comments changed since a time. */
  fetchComments(
    token: Secret,
    repo: string,
    number: number,
    since: number | null,
  ): Promise<IncomingMessage[]>;
  /** Posts in the name of whoever the token belongs to. */
  postComment(token: Secret, repo: string, number: number, body: string): Promise<IncomingMessage>;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 50;
/** A fetch stops here, so a result this long may be missing the newest comments. */
export const MAX_COMMENTS = PAGE_SIZE * MAX_PAGES;

export function createGitHubApi(
  config: Pick<Config, "github"> & Who,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): GitHubApi {
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const { apiUrl, webUrl, clientId, clientSecret, scopes } = config.github;

  async function request(url: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    let answer: string;
    try {
      response = await send(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      answer = await response.text();
    } catch {
      throw new GitHubUnclearError("GitHub didn't answer.");
    }
    if (response.status >= 500) {
      throw new GitHubUnclearError(`GitHub had a problem (${response.status}).`);
    }
    let data: unknown = null;
    try {
      data = JSON.parse(answer);
    } catch {
      if (response.ok) throw new GitHubUnclearError("GitHub's answer made no sense.");
    }
    if (!response.ok) {
      throw new GitHubError(
        response.status,
        stringOr(objectOr(data)?.["message"]) || "GitHub said no.",
      );
    }
    return data;
  }

  const headers = (token: Secret) => ({
    authorization: `Bearer ${token.reveal()}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "dtinth-hub",
  });
  const get = (token: Secret, path: string) => request(apiUrl + path, { headers: headers(token) });
  const issuePath = (repo: string, number: number) => {
    const [owner = "", name = ""] = repo.split("/");
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`;
  };

  const api: GitHubApi = {
    authorizeUrl({ state, challenge, redirectUri }) {
      const url = new URL(`${webUrl}/login/oauth/authorize`);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: scopes,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        allow_signup: "false",
      }).toString();
      return url.toString();
    },

    async exchangeCode({ code, verifier, redirectUri }) {
      const data = objectOr(
        await request(`${webUrl}/login/oauth/access_token`, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({
            client_id: clientId,
            client_secret: clientSecret.reveal(),
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
          }),
        }),
      );
      const token = stringOr(data?.["access_token"]);
      if (token === "") {
        // GitHub answers 200 with an error inside when a code is wrong or used up.
        throw new GitHubError(
          400,
          stringOr(data?.["error_description"]) || "GitHub gave no token.",
        );
      }
      return new Secret(token);
    },

    async login(token) {
      const login = stringOr(objectOr(await get(token, "/user"))?.["login"]);
      if (login === "") throw new GitHubUnclearError("GitHub's answer made no sense.");
      return login;
    },

    async fetchThread(token, repo, number, since) {
      const [issue, repository] = await Promise.all([
        get(token, issuePath(repo, number)),
        get(token, issuePath(repo, number).replace(/\/issues\/\d+$/, "")),
      ]);
      const source = objectOr(issue);
      const about = objectOr(repository);
      const thread =
        source &&
        about &&
        readThread(stringOr(about["full_name"]), about["private"] === true, source);
      if (!thread) throw new GitHubUnclearError("GitHub's answer made no sense.");
      return {
        thread,
        body: readIssueBody(config, source),
        comments: await api.fetchComments(token, repo, number, since),
      };
    },

    async fetchComments(token, repo, number, since) {
      const comments: IncomingMessage[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const query = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) });
        if (since !== null) query.set("since", new Date(since).toISOString());
        const rows = await get(token, `${issuePath(repo, number)}/comments?${query}`);
        if (!Array.isArray(rows)) throw new GitHubUnclearError("GitHub's answer made no sense.");
        for (const row of rows) {
          const comment = objectOr(row);
          const message = comment && readComment(config, comment);
          if (message) comments.push(message);
        }
        if (rows.length < PAGE_SIZE) return comments;
      }
      return comments;
    },

    async postComment(token, repo, number, body) {
      const comment = objectOr(
        await request(`${apiUrl}${issuePath(repo, number)}/comments`, {
          method: "POST",
          headers: { ...headers(token), "content-type": "application/json" },
          body: JSON.stringify({ body }),
        }),
      );
      const message = comment && readComment(config, comment);
      if (!message) throw new GitHubUnclearError("GitHub's answer made no sense.");
      return message;
    },
  };
  return api;
}
