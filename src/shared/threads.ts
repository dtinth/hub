/** The two places where conversations live, and how to name one of them. */

export type ThreadRef =
  | { source: "github"; repo: string; number: number }
  /** The commit that a channel starts at, by its full ID. It doesn't have to be the topmost one. */
  | { source: "devnull"; root: string };

export type Source = ThreadRef["source"];

export const SITE_NAMES = { github: "GitHub", devnull: "dev-null.sh" } as const satisfies Record<
  Source,
  string
>;

const COMMIT_ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;

/**
 * Reads `https://github.com/owner/repo/issues/12`, `owner/repo#12`, or a claw link to the same page,
 * and `https://dev-null.sh/@name/commits/<id>`, or only that ID.
 */
export function parseThreadRef(input: string): ThreadRef | null {
  const text = input.trim();
  const short = text.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (short) return issue(short[1]!, short[2]!);
  if (new RegExp(`^${COMMIT_ID.source}$`, "i").test(text)) return commit(text);
  let path = text;
  try {
    path = new URL(text).pathname;
  } catch {
    // Not an address: it may still be a path, as when the page reads its own location.
  }
  const onDevNull = path.match(new RegExp(`^/@[\\w.-]+/commits/(${COMMIT_ID.source})(?:/|$)`, "i"));
  if (onDevNull) return commit(onDevNull[1]!);
  const long = path.match(/^\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:\/|$)/);
  return long ? issue(long[1]!, long[2]!) : null;
}

const commit = (id: string): ThreadRef => ({ source: "devnull", root: id.toLowerCase() });

function issue(repo: string, digits: string): ThreadRef | null {
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  if (repo.split("/").some((part) => part === "." || part === "..")) return null;
  return { source: "github", repo, number };
}

/** The same for every way to write the same thread. */
export function threadKey(ref: ThreadRef): string {
  return ref.source === "github" ? `${ref.repo.toLowerCase()}#${ref.number}` : ref.root;
}

export function isSameThread(a: ThreadRef, b: ThreadRef): boolean {
  return a.source === b.source && threadKey(a) === threadKey(b);
}

/** The 7 characters that dev-null.sh shows for a commit. */
const shortHash = (id: string) => id.replaceAll("-", "").slice(-7);

export function threadLabel(ref: ThreadRef): string {
  return ref.source === "github"
    ? `${ref.repo}#${ref.number}`
    : `dev-null.sh ${shortHash(ref.root)}`;
}

/** A name to start from for an agent, such as `claw-12` for `dtinth/claw#12`. */
export function suggestAgentName(ref: ThreadRef): string {
  if (ref.source === "devnull") return `devnull-${shortHash(ref.root)}`;
  const name = (ref.repo.split("/")[1] ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `${name.slice(0, 28)}-${ref.number}`.replace(/^-+/, "");
}
