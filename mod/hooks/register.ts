/**
 * Ties a session of Claude Code to one channel of the hub, from inside the session.
 *
 * A trial, to find out what a mod can do in a session that nobody looks at. So it works with the hub
 * as it is today: it reads the channel's issue on GitHub and answers there, both through claw. When
 * the trial goes well, only `ask` and `answer` have to change, to talk with the hub itself.
 */
import type { ModEvent, Mods, On } from "./api.ts";
import {
  describeNews,
  linkTo,
  nameOf,
  newsFor,
  readChangedAt,
  readComments,
  readLink,
  readTie,
  type Thread,
  type Tie,
} from "./thread.ts";

const LOOK_EVERY_MS = 5000;
const CLAW_TIMEOUT_MS = 20_000;
/** GitHub's own limit for a comment. */
const MAX_LENGTH = 65_536;
const ANSWER = "mcp__hub-channel__answer";

let login = "";
let claw = "";
let session = "";
let tie: Tie | null = null;
/** One look at a time. A look lasts until its message has started a turn. */
let looking = false;
/** After the user stops a turn, Claude Code takes nothing from a mod until they type something. */
let held = false;
let problem = "";

const keyOf = (id: string): string => `session:${id}`;
const lineOf = (text: string): string => text.trim().split("\n").at(-1) ?? "";
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Asks GitHub as the bot. Throws with a line for the user when that doesn't work. */
async function ask($: Mods, repo: string, args: string[], stdin?: string): Promise<string> {
  const result = await $.process.run([claw, "exec", "--repo", repo, "--", "gh", "api", ...args], {
    timeoutMs: CLAW_TIMEOUT_MS,
    ...(stdin === undefined ? {} : { stdin }),
  });
  if (result.exitCode === 0) return result.stdout;
  throw new Error(lineOf(result.stderr) || `claw ended with ${result.exitCode}.`);
}

async function commentsSince($: Mods, thread: Thread, since: string) {
  const path = `repos/${thread.repo}/issues/${thread.number}/comments`;
  return readComments(await ask($, thread.repo, [`${path}?per_page=100&since=${since}`]));
}

async function keep($: Mods, next: Tie): Promise<void> {
  tie = next;
  await $.store.set(keyOf(session), next);
}

function show($: Mods, text: string): void {
  problem = text;
  $.ui.status(text === "" ? undefined : text);
}

/** Picks up where an earlier process of this session stopped. */
async function pickUp($: Mods): Promise<void> {
  session = await $.session.id();
  tie = readTie(await $.store.get(keyOf(session)));
}

/** Looks for new words once, and starts a turn with them. */
async function look($: Mods): Promise<void> {
  if (tie === null || looking || held) return;
  looking = true;
  const from = tie;
  try {
    const news = newsFor(from, await commentsSince($, from, from.since), login);
    if (tie !== from) return;
    for (const comment of news.changed) {
      $.ui.log(`Comment ${comment.id} was edited, so Claude doesn't get it. Write it again.`);
    }
    if (news.words.length > 0) {
      const text = describeNews(from, news.words, login, ANSWER);
      const { drop } = await $.prompt.submit({ text });
      if (drop !== undefined) {
        held = true;
        show($, `A message in ${nameOf(from)} waits until you type something here: ${drop}`);
        return;
      }
    }
    // The tie moves only now. A message that started no turn is still new at the next look.
    if (tie === from && news.tie !== from) await keep($, news.tie);
    if (problem !== "") show($, "");
  } catch (error) {
    show($, `Can't follow ${nameOf(from)}: ${messageOf(error)}`);
  } finally {
    looking = false;
  }
}

/** Ties this session to a thread, from now on. What was written before stays there. */
async function follow($: Mods, thread: Thread): Promise<string> {
  try {
    const path = `repos/${thread.repo}/issues/${thread.number}`;
    const since = readChangedAt(await ask($, thread.repo, [path]));
    const latest = await commentsSince($, thread, since);
    await keep($, { ...thread, since, after: Math.max(0, ...latest.map(({ id }) => id)) });
  } catch (error) {
    return `Not tied to ${nameOf(thread)}: ${messageOf(error)}`;
  }
  held = false;
  show($, "");
  return `This session follows ${linkTo(thread)} from now on. What @${login} writes there arrives here, and ${ANSWER} answers there. It stays that way when the session restarts. /hub off ends it.`;
}

async function runCommand($: Mods, args: string): Promise<string> {
  if (args === "") {
    if (tie === null) return "This session follows no channel. Type /hub and a link to its issue.";
    return [`This session follows ${linkTo(tie)}.`, problem].filter(Boolean).join(" ");
  }
  if (args === "off") {
    tie = null;
    show($, "");
    await $.store.delete(keyOf(session));
    return "This session follows no channel any more.";
  }
  const thread = readLink(args);
  if (thread === null) return "That isn't a link to an issue or a pull request.";
  return follow($, thread);
}

async function answer($: Mods, text: string): Promise<string> {
  if (tie === null)
    return "Not posted. This session follows no channel. The user ties it with /hub.";
  if (text.trim() === "") return "Not posted. The text is empty.";
  if (text.length > MAX_LENGTH) return "Not posted. GitHub takes 65,536 characters at most.";
  const to = tie;
  try {
    const path = `repos/${to.repo}/issues/${to.number}/comments`;
    await ask($, to.repo, [path, "--input", "-"], JSON.stringify({ body: text }));
    return `Posted on ${linkTo(to)}.`;
  } catch (error) {
    return `It isn't certain that this was posted on ${linkTo(to)}. Look there before you try again. ${messageOf(error)}`;
  }
}

export function register(on: On, options: { login: string; claw: string }): void {
  login = options.login;
  claw = options.claw;

  on("session.start", async ($, event, next) => {
    await pickUp($);
    $.clock.every(LOOK_EVERY_MS, () => void look($));
    await $.tool.register({
      name: "answer",
      description:
        "Answers the user in the hub, as a comment on the issue that this session follows. Use it when a message came from the hub. If the outcome isn't certain, look at the issue before you call it again.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "The comment, in GitHub's Markdown." } },
        required: ["text"],
      },
    });
    // Last, because it throws when another plugin has the name.
    await $.command.register({
      name: "hub",
      description: "Follow a channel of the hub in this session",
      argumentHint: "[link to its issue | off]",
      immediate: true,
    });
    return next(event);
  });

  // /clear and /resume change the session's ID without a new process.
  on("classic.SessionStart", async ($, event, next) => {
    const result = await next(event);
    const id = await $.session.id();
    if (id === session) return result;
    if (event.source === "clear" && tie !== null) {
      await $.store.delete(keyOf(session));
      session = id;
      await keep($, tie);
    } else {
      await pickUp($);
    }
    return result;
  });

  on("turn.complete", async (_$, event: ModEvent, next) => {
    if (event.agentId === undefined) held = false;
    return next(event);
  });

  on("command.run", { command: "hub" }, async ($, event) => ({
    text: await runCommand($, (event.args ?? "").trim()),
  }));

  on("tool.call", { tool: ANSWER }, async ($, event) => ({
    result: await answer($, typeof event.text === "string" ? event.text : ""),
  }));
}
