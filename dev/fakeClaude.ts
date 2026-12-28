/** A folder in which `dev/claude.ts` plays Claude Code, with sessions that a test makes up. */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface FakeSession {
  id: string;
  kind: "background" | "interactive";
  running: boolean;
  /** It waits for an answer in its terminal. */
  asking: boolean;
  /** It is in the middle of a turn. */
  busy?: boolean;
  /**
   * `old`: it was started before an update, and `claude respawn` moves it over. `stuck`: it runs
   * another build after that, too.
   */
  build?: "old" | "stuck";
  /** How many more looks it takes until a restarted session is back. */
  startsIn?: number;
  restarts?: number;
}

export interface FakeState {
  signedIn: boolean;
  signInEndsAt: number | null;
  trusted: boolean;
  sessions: FakeSession[];
  cloud: Record<string, "open" | "archived">;
}

export class FakeClaude {
  readonly command = fileURLToPath(new URL("claude.ts", import.meta.url));
  readonly folder = mkdtempSync(join(tmpdir(), "claude-"));
  readonly env = { FAKE_CLAUDE: this.folder };

  constructor() {
    this.set({ signedIn: true, signInEndsAt: null, trusted: true, sessions: [], cloud: {} });
  }

  get state(): FakeState {
    return JSON.parse(readFileSync(join(this.folder, "state.json"), "utf8")) as FakeState;
  }

  set(change: Partial<FakeState>): void {
    const file = join(this.folder, "state.json");
    const before = existsSync(file) ? this.state : {};
    writeFileSync(file, JSON.stringify({ ...before, ...change }));
  }

  /** Every message that a session got, in order. */
  heard(): { session: string; text: string }[] {
    const file = join(this.folder, "heard.jsonl");
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf8").trim().split("\n");
    return lines.map((line) => JSON.parse(line) as { session: string; text: string });
  }
}
