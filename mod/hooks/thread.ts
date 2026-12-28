/** What the mod knows about GitHub. Nothing in here asks for anything. */

/** One issue or pull request, which is what a channel of the hub is a copy of. */
export interface Thread {
  repo: string;
  number: number;
}

/** A tie between a session and a thread. The times and numbers are GitHub's own. */
export interface Tie extends Thread {
  /** The last comment that was looked at. */
  after: number;
  since: string;
}

export interface Comment {
  id: number;
  author: string;
  /** The app that wrote it in the author's name, if one did. */
  app: string | null;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** The person writes by hand through claw's page too. Any other app is an agent. */
const OWN_APP = "dtinth-claw";

const LINK =
  /^(?:https?:\/\/[^/\s]+\/)?([\w.-]+\/[\w.-]+)(?:#|\/(?:issues|pull)\/)(\d+)(?:[/?#]\S*)?$/;

/** Reads a link to an issue, on GitHub or with the hub's host, or the short form owner/repo#12. */
export function readLink(text: string): Thread | null {
  const [, repo, number] = LINK.exec(text.trim()) ?? [];
  return repo === undefined ? null : { repo, number: Number(number) };
}

export const nameOf = ({ repo, number }: Thread): string => `${repo}#${number}`;
/** GitHub sends this on to the pull request, if it is one. */
export const linkTo = ({ repo, number }: Thread): string =>
  `https://github.com/${repo}/issues/${number}`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

export function readComments(json: string): Comment[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new TypeError("GitHub's answer isn't a list of comments.");
  return list.filter(isObject).flatMap((comment) => {
    const id = comment["id"];
    if (typeof id !== "number") return [];
    const user = comment["user"];
    const app = comment["performed_via_github_app"];
    return [
      {
        id,
        author: isObject(user) ? textOf(user["login"]) : "",
        app: isObject(app) ? textOf(app["slug"]) : null,
        body: textOf(comment["body"]),
        createdAt: textOf(comment["created_at"]),
        updatedAt: textOf(comment["updated_at"]),
      },
    ];
  });
}

export function readChangedAt(json: string): string {
  const issue: unknown = JSON.parse(json);
  const at = isObject(issue) ? textOf(issue["updated_at"]) : "";
  if (at === "") throw new TypeError("GitHub's answer isn't an issue.");
  return at;
}

export interface News {
  /** Certainly the person's own words. */
  words: Comment[];
  /** In the person's name, but changed since. GitHub's list doesn't say by whom. */
  changed: Comment[];
  /** The same tie, moved past all of them. */
  tie: Tie;
}

export function newsFor(tie: Tie, comments: Comment[], login: string): News {
  const fresh = comments
    .filter((comment) => comment.id > tie.after)
    .toSorted((one, other) => one.id - other.id);
  const mine = fresh.filter(
    ({ author, app }) =>
      author.toLowerCase() === login.toLowerCase() && (app === null || app === OWN_APP),
  );
  const last = fresh.at(-1);
  return {
    words: mine.filter((comment) => comment.createdAt === comment.updatedAt),
    changed: mine.filter((comment) => comment.createdAt !== comment.updatedAt),
    tie: last ? { ...tie, after: last.id, since: last.createdAt } : tie,
  };
}

/** What Claude reads. Claude Code puts a line in front that says which mod it comes from. */
export function describeNews(thread: Thread, words: Comment[], login: string, tool: string) {
  return [
    `The user wrote this to you in the hub, in the channel for ${linkTo(thread)}:`,
    ...words.map((comment) => comment.body),
    `Answer there with the tool ${tool}, because they may not be looking at this session. Mention @${login} in the answer when you need them or have finished. Leave the mention out when you only report progress.`,
  ].join("\n\n");
}

/** Reads what an earlier process of this session kept. */
export function readTie(value: unknown): Tie | null {
  if (!isObject(value)) return null;
  const { repo, number, after, since } = value;
  return typeof repo === "string" &&
    typeof number === "number" &&
    typeof after === "number" &&
    typeof since === "string"
    ? { repo, number, after, since }
    : null;
}
