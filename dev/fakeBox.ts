/** The built program for the boxes in a process of its own, set up the way a person does it. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeClaude } from "./fakeClaude.ts";

const PROGRAM = fileURLToPath(new URL("../dist/box/hub-box.mjs", import.meta.url));

export class FakeBox {
  readonly claude = new FakeClaude();
  readonly #home = mkdtempSync(join(tmpdir(), "box-"));
  /** Everything that the program has printed. */
  output = "";
  #program: ChildProcess | null = null;

  #start(args: string[]): ChildProcess {
    const program = spawn(process.execPath, [PROGRAM, ...args], {
      env: {
        PATH: process.env["PATH"],
        HOME: this.#home,
        XDG_CONFIG_HOME: this.#home,
        HUB_BOX_CLAUDE: this.claude.command,
        ...this.claude.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    for (const stream of [program.stdout, program.stderr]) {
      stream.on("data", (chunk: Buffer) => (this.output += chunk.toString("utf8")));
    }
    return program;
  }

  /** Runs setup and answers its questions. Returns its exit code. */
  async setup(address: string, key: string): Promise<number | null> {
    const program = this.#start(["setup", address]);
    const exited = once(program, "exit");
    for (const [question, answer] of [
      ["key", key],
      ["in the cloud", ""],
    ] as const) {
      while (!this.output.includes(question) && program.exitCode === null) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      program.stdin?.write(`${answer}\n`);
    }
    await exited;
    return program.exitCode;
  }

  /** Who may read the settings, as in `600`. */
  settingsMode(): string {
    const { mode } = statSync(join(this.#home, "hub-box", "settings.json"));
    return (mode & 0o777).toString(8);
  }

  run(): void {
    this.#program = this.#start(["run"]);
  }

  async stop(): Promise<number | null> {
    const program = this.#program;
    this.#program = null;
    if (!program || program.exitCode !== null) return program?.exitCode ?? null;
    const exited = once(program, "exit");
    program.kill("SIGTERM");
    await exited;
    return program.exitCode;
  }
}
