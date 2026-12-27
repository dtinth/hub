/**
 * Runs Claude Code, with or without a terminal. Values always travel as arguments or as environment
 * variables, so no shell ever reads one as code.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

export interface Ran {
  code: number | null;
  output: string;
  errors: string;
}
export type Run = (args: string[], options: { timeoutMs: number; cwd?: string }) => Promise<Ran>;

export interface TerminalOptions {
  /** Hang up once this shows. */
  until: RegExp;
  timeoutMs: number;
}
/** Resolves with what the terminal showed, without its colors and cursor moves. */
export type RunInTerminal = (args: string[], options: TerminalOptions) => Promise<string>;

/** Claude Code opens the session after it has handed the text over. Let it get there. */
const HANG_UP_AFTER_MS = 1500;
const KILL_AFTER_MS = 5000;

export function createRunner(command: string): { run: Run; runInTerminal: RunInTerminal } {
  return {
    run: (args, { timeoutMs, cwd }) =>
      new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: timeoutMs,
          ...(cwd !== undefined && existsSync(cwd) ? { cwd } : {}),
        });
        let output = "";
        let errors = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));
        child.on("error", reject);
        // Not "close": a session that this starts may keep the pipes open for as long as it lives.
        child.on("exit", (code) =>
          setTimeout(() => {
            child.stdout.destroy();
            child.stderr.destroy();
            if (code === null) reject(new Error("Claude Code took too long to answer."));
            else resolve({ code, output: plain(output), errors: plain(errors) });
          }, 50),
        );
      }),

    runInTerminal: (args, { until, timeoutMs }) =>
      new Promise((resolve, reject) => {
        const { argv, env } = terminalCommand(process.platform, [command, ...args]);
        const child = spawn("script", argv, {
          stdio: ["pipe", "pipe", "ignore"],
          // A group of its own, so that hanging up reaches everything in it.
          detached: true,
          env: { ...process.env, TERM: "xterm-256color", ...env },
        });
        const kill = (signal: NodeJS.Signals) => {
          if (child.pid === undefined || child.exitCode !== null) return;
          try {
            process.kill(-child.pid, signal);
          } catch {
            // It ended by itself in the meantime.
          }
        };
        const timers: ReturnType<typeof setTimeout>[] = [];
        const hangUp = () => {
          kill("SIGTERM");
          timers.push(setTimeout(() => kill("SIGKILL"), KILL_AFTER_MS));
        };
        timers.push(setTimeout(hangUp, timeoutMs));
        let seen = "";
        let found = false;
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          seen += chunk;
          if (found || !until.test(plain(seen))) return;
          found = true;
          timers.push(setTimeout(hangUp, HANG_UP_AFTER_MS));
        });
        child.on("error", reject);
        child.on("exit", () => {
          for (const timer of timers) clearTimeout(timer);
          child.stdout.destroy();
          resolve(plain(seen));
        });
      }),
  };
}

/**
 * `script` comes with Linux and macOS, and gives a command a terminal. Apple's takes the command as
 * it is. The other one wants a line for a shell, so that line only names variables.
 */
export function terminalCommand(
  platform: NodeJS.Platform,
  command: string[],
): { argv: string[]; env: Record<string, string> } {
  if (platform === "darwin") return { argv: ["-q", "/dev/null", ...command], env: {} };
  const names = command.map((_, index) => `HUB_BOX_${index}`);
  const line = `exec ${names.map((name) => `"$${name}"`).join(" ")}`;
  return {
    argv: ["-qfec", line, "/dev/null"],
    env: {
      SHELL: "/bin/sh",
      ...Object.fromEntries(names.map((name, index) => [name, command[index]!])),
    },
  };
}

export function plain(output: string): string {
  return stripVTControlCharacters(output).replace(/\r+\n?/g, "\n");
}
