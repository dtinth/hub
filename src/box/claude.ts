/**
 * Wakes a Claude session. This is the only file that knows how, so what a home lab proves wrong
 * changes here and nowhere else.
 *
 * Every way is one that Claude Code's documentation describes. The one for running sessions needs
 * version 2.1.285:
 *
 * - In the cloud: `claude -p TEXT --cloud ID` queues a message.
 *   https://code.claude.com/docs/en/claude-code-on-the-web#send-follow-ups-from-the-cli
 * - On this box, running: `claude --resume ID TEXT` hands the text to the running background session
 *   and then opens it. That needs a terminal, so this makes one and hangs up.
 *   https://code.claude.com/docs/en/sessions#resume-a-running-background-session
 *   After an update, a session may still run the build it was started with. Claude Code then refuses,
 *   and `claude respawn` moves the session over. That restarts it, so it has to be idle.
 *   https://code.claude.com/docs/en/agent-view#manage-sessions-from-the-shell
 * - On this box, stopped: `claude --resume ID --bg TEXT` goes on under the same ID. If it was running
 *   after all, Claude Code starts a copy of it and says so. A copy would answer beside the original,
 *   so this stops the copy and wakes the original.
 *   https://code.claude.com/docs/en/agent-view#dispatch-an-agent-from-your-shell
 */
import { homedir } from "node:os";
import { isAgentName, isSessionId } from "../shared/agents.ts";
import type { Call, Outcome } from "../shared/calls.ts";
import type { Run, RunInTerminal } from "./process.ts";

export interface SignIn {
  /** Null when Claude Code didn't say. */
  signedIn: boolean | null;
  endsAt: number | null;
}

export interface Claude {
  wake(call: Call): Promise<Outcome>;
  signIn(): Promise<SignIn>;
}

const COMMAND_MS = 90_000;
const HAND_OVER_MS = 60_000;
/** Claude Code breaks its lines to fit the terminal, so a space may be a new line. */
const HANDED_OVER = /Sent\s+your\s+prompt|Your\s+prompt\s+was\s+not\s+sent/i;
const OTHER_BUILD = /different\s+Claude\s+Code\s+build/i;
/** How often, and how many times, to look whether a session is back after a restart. */
const LOOK_EVERY_MS = 1000;
const LOOKS = 30;

/** One fixed sentence. Nothing from a comment or a title ever gets in here. */
export function wakingWords(agent: string): string {
  return `The hub has something new for ${agent}. Call the read tool of the hub connector with agent ${agent}, and act on what is marked NEW.`;
}

const later = (problem: string): Outcome => ({ result: "later", problem });
const failed = (problem: string): Outcome => ({ result: "failed", problem });

interface Session {
  id: string | null;
  sessionId: string | null;
  kind: string | null;
  cwd: string | null;
  running: boolean;
  /** Its turn is over and nothing of its own is going on, so a restart interrupts nothing. */
  idle: boolean;
  /** It asked something in its terminal and takes nothing else until that is answered. */
  asking: boolean;
}

export function createClaude(
  run: Run,
  runInTerminal: RunInTerminal,
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): Claude {
  async function sessions(): Promise<Session[]> {
    const { output } = await run(["agents", "--json", "--all"], { timeoutMs: COMMAND_MS });
    return readSessions(output);
  }

  const find = async (session: string) =>
    (await sessions()).find(({ sessionId }) => sessionId === session);

  async function wakeCloud(session: string, words: string): Promise<Outcome> {
    const { output, errors } = await run(
      ["-p", words, "--cloud", session, "--output-format", "json"],
      { timeoutMs: COMMAND_MS },
    );
    const answer = lastJson(output);
    if (answer?.["ok"] === true) return { result: "rung" };
    const problem = firstLine(text(answer?.["error"]) ?? errors ?? output);
    return /not found|is archived/i.test(problem) ? failed(problem) : later(problem);
  }

  async function wakeHere(session: string, words: string): Promise<Outcome> {
    const known = await find(session);
    if (known?.running) return wakeRunning(known, session, words);
    const outcome = await wakeStopped(session, words, known?.cwd ?? homedir());
    if (outcome !== "it is running") return outcome;
    const now = await find(session);
    return now?.running
      ? wakeRunning(now, session, words)
      : later("The session was still stopping. The hub tries again.");
  }

  async function wakeRunning(known: Session, session: string, words: string): Promise<Outcome> {
    if (known.kind !== "background") {
      // A second Claude would write into the same conversation.
      return later("The session is open in a terminal. Type /bg there, and the hub can wake it.");
    }
    if (known.asking) return later("The session waits for your answer in claude agents.");
    const seen = await handOver(session, words);
    if (seen === null) return { result: "rung" };
    if (!OTHER_BUILD.test(seen)) return later(seen);

    // It may have started a turn since the first look, and a restart would cut that off.
    const now = await find(session);
    if (!now?.idle || now.id === null) {
      return later("It runs an older build of Claude Code, and is busy. It has to finish first.");
    }
    const { code, output, errors } = await run(["respawn", now.id], { timeoutMs: COMMAND_MS });
    if (code !== 0) return later(firstLine(errors || output));
    for (let look = 0; look < LOOKS; look++) {
      if ((await find(session))?.idle) {
        const again = await handOver(session, words);
        return again === null ? { result: "rung" } : later(again);
      }
      await wait(LOOK_EVERY_MS);
    }
    return later("It was restarted to get the current build of Claude Code, and isn't back yet.");
  }

  /** Gives a running session its next turn. Null when it has it, otherwise the reason. */
  async function handOver(session: string, words: string): Promise<string | null> {
    const seen = await runInTerminal(["--resume", session, words], {
      until: HANDED_OVER,
      timeoutMs: HAND_OVER_MS,
    });
    // Whichever comes first counts. What follows is the session's own screen, with anything on it.
    if (/^sent/i.test(seen.match(HANDED_OVER)?.[0] ?? "")) return null;
    const reason = seen
      .replace(/\s+/g, " ")
      .replace(/^ ?Sending your prompt to [^…]*… ?/, "")
      // From here on it is advice for somebody at a terminal.
      .replace(/ Run `claude attach.*$/, "");
    return firstLine(reason) || "The running session didn't take the message.";
  }

  async function wakeStopped(
    session: string,
    words: string,
    cwd: string,
  ): Promise<Outcome | "it is running"> {
    const { code, output, errors } = await run(["--resume", session, "--bg", words], {
      timeoutMs: COMMAND_MS,
      cwd,
    });
    if (code !== 0) {
      const problem = firstLine(errors || output);
      return /No conversation found|not trusted/i.test(problem) ? failed(problem) : later(problem);
    }
    if (!/^note:.*copy/m.test(output + errors)) return { result: "rung" };
    const copy = output.match(/^backgrounded\W+([0-9a-f]{6,})/m)?.[1];
    const stopped = copy !== undefined && (await run(["stop", copy], { timeoutMs: COMMAND_MS }));
    if (stopped && stopped.code === 0) return "it is running";
    return later(
      `A copy of the session was started by mistake. Stop it: claude stop ${copy ?? ""}`,
    );
  }

  return {
    async wake({ agent, place, session }) {
      // The hub checked both already. They are about to be a command, so check them here too.
      if (!isAgentName(agent) || !isSessionId(place, session)) {
        return failed("The hub sent an address that isn't one.");
      }
      const words = wakingWords(agent);
      try {
        return await (place === "cloud" ? wakeCloud(session, words) : wakeHere(session, words));
      } catch (error) {
        return later(error instanceof Error ? error.message : String(error));
      }
    },

    async signIn() {
      try {
        const { code, output } = await run(["auth", "status"], { timeoutMs: COMMAND_MS });
        const ends = lastJson(output)?.["loginExpiresAt"];
        const endsAt = typeof ends === "string" || typeof ends === "number" ? +new Date(ends) : NaN;
        return { signedIn: code === 0, endsAt: Number.isNaN(endsAt) ? null : endsAt };
      } catch {
        return { signedIn: null, endsAt: null };
      }
    },
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Claude Code may print a notice before its answer. */
function lastJson(output: string): Record<string, unknown> | null {
  const start = output.indexOf("{");
  const value = start === -1 ? null : parse(output.slice(start));
  return isObject(value) ? value : null;
}

function readSessions(output: string): Session[] {
  const start = output.indexOf("[");
  const list = start === -1 ? null : parse(output.slice(start));
  if (!Array.isArray(list)) throw new Error("Claude Code didn't list its sessions.");
  return list.filter(isObject).map((entry) => ({
    id: text(entry["id"]),
    sessionId: text(entry["sessionId"]),
    kind: text(entry["kind"]),
    cwd: text(entry["cwd"]),
    running: typeof entry["pid"] === "number",
    idle:
      entry["status"] === "idle" && entry["state"] !== "working" && entry["state"] !== "blocked",
    asking: entry["status"] === "waiting",
  }));
}

/** Enough of an error to show on the page. */
function firstLine(output: string): string {
  const line =
    output
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.slice(0, 300);
}
