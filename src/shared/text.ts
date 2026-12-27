/** Small pure functions over comment text, shared by the server and the page. */

/** Drops the parts of a comment where an @name is not a call: code, quotes and hidden notes. */
function spokenText(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^ {0,3}(```+|~~~+)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, " ")
    .replace(/(`+)(?!`)[^]*?[^`]\1(?!`)/g, " ")
    .replace(/^ {0,3}>.*$/gm, " ");
}

/** Whether a comment calls `login`, as in `@dtinth`. `@dtinth-claw` and `me@dtinth` don't count. */
export function mentions(body: string, login: string): boolean {
  const name = login.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w@/.-])@${name}(?![\\w-]|/\\w)`, "i").test(spokenText(body));
}

/**
 * The replies an agent offers in a hidden block at the end of its comment, the same convention that
 * claw's own pages read:
 *
 *     <!--
 *     Suggested quick replies:
 *     - (A)
 *     - (B)
 *     -->
 */
export function parseQuickReplies(body: string): string[] {
  const match = body.match(/<!--\s*Suggested quick replies:\s*([\s\S]*?)-->/i);
  if (!match) return [];
  return match[1]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter((line) => line !== "");
}

const segmenter = new Intl.Segmenter();

/** Cuts text to `max` characters as a reader counts them, so a Thai vowel stays on its letter. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const characters = Array.from(segmenter.segment(text), (part) => part.segment);
  if (characters.length <= max) return text;
  return (
    characters
      .slice(0, max - 1)
      .join("")
      .trimEnd() + "…"
  );
}

/** One plain line that says what a comment is about, for lists. */
export function excerpt(body: string, max = 140): string {
  const text = body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/^[ \t]*(#{1,6}|[-*+]|>+)[ \t]+/gm, "")
    .replace(/[*`~]{1,3}(?=\S)|(?<=\S)[*`~]{1,3}/g, "")
    .replace(/(?<!\w)_{1,3}(?=\S)|(?<=\S)_{1,3}(?!\w)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return shorten(text, max);
}

/** GitHub's own limit for a comment. */
export const MAX_COMMENT_LENGTH = 65_536;

/** GitHub stores line ends its own way, so two copies of one text are compared without them. */
export function sameText(a: string, b: string): boolean {
  const plain = (text: string) => text.replace(/\r\n?/g, "\n").trim();
  return plain(a) === plain(b);
}

export interface ThreadRef {
  repo: string;
  number: number;
}

/** Reads `https://github.com/owner/repo/issues/12`, `owner/repo#12`, or a claw link to the same page. */
export function parseThreadRef(input: string): ThreadRef | null {
  const text = input.trim();
  const short = text.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (short) return check(short[1]!, short[2]!);
  let path = text;
  try {
    path = new URL(text).pathname;
  } catch {
    // Not an address: it may still be a path, as when the page reads its own location.
  }
  const long = path.match(/^\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)(?:\/|$)/);
  return long ? check(long[1]!, long[2]!) : null;

  function check(repo: string, digits: string): ThreadRef | null {
    const number = Number(digits);
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    if (repo.split("/").some((part) => part === "." || part === "..")) return null;
    return { repo, number };
  }
}
