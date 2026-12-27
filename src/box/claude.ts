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
 * - On this box, stopped: `claude --resume ID --bg TEXT` goes on under the same ID, or in a copy, and
 *   then it says so.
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
const HANDED_OVER = /Sent your prompt|Your prompt was not sent/i;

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
  /** It asked something in its terminal and takes nothing else until that is answered. */
  asking: boolean;
}

export function createClaude(run: Run, runInTerminal: RunInTerminal): Claude {
  async function sessions(): Promise<Session[]> {
    const { output } = await run(["agents", "--json", "--all"], { timeoutMs: COMMAND_MS });
    return readSessions(output);
  }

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
    const known = (await sessions()).find(({ sessionId }) => sessionId === session);
    if (!known?.running) return wakeStopped(session, words, known?.cwd ?? homedir());
    if (known.kind !== "background") {
      // A second Claude would write into the same conversation.
      return later("The session is open in a terminal. Type /bg there, and the hub can wake it.");
    }
    if (known.asking) return later("The session waits for your answer in claude agents.");
    return wakeRunning(session, words);
  }

  async function wakeRunning(session: string, words: string): Promise<Outcome> {
    const seen = await runInTerminal(["--resume", session, words], {
      until: HANDED_OVER,
      timeoutMs: HAND_OVER_MS,
    });
    // Whichever comes first counts. What follows is the session's own screen, with anything on it.
    if (/^sent/i.test(seen.match(HANDED_OVER)?.[0] ?? "")) return { result: "rung" };
    return later(firstLine(seen) || "The running session didn't take the message.");
  }

  async function wakeStopped(session: string, words: string, cwd: string): Promise<Outcome> {
    const { code, output, errors } = await run(["--resume", session, "--bg", words], {
      timeoutMs: COMMAND_MS,
      cwd,
    });
    if (code !== 0) {
      const problem = firstLine(errors || output);
      return /No conversation found|not trusted/i.test(problem) ? failed(problem) : later(problem);
    }
    if (!/^note:/m.test(output + errors)) return { result: "rung" };
    const short = output.match(/backgrounded\W+([0-9a-f]{6,})/)?.[1];
    const copy = (await sessions()).find(({ id }) => id !== null && id === short)?.sessionId;
    return copy && isSessionId("box", copy)
      ? { result: "rung", session: copy }
      : { result: "rung" };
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
