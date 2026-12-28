/**
 * The small part of Claude Code's mods API that this mod uses. Claude Code's own declarations are a
 * megabyte that changes with every release, so they aren't kept here.
 */

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Mods {
  clock: { every(ms: number, fn: () => void): { cancel(): void } };
  command: {
    register(command: {
      name: string;
      description: string;
      argumentHint?: string;
      immediate?: true;
    }): Promise<unknown>;
  };
  process: {
    run(argv: readonly string[], init?: { stdin?: string; timeoutMs?: number }): Promise<RunResult>;
  };
  prompt: { submit(prompt: { text: string }): Promise<{ drop?: string | undefined }> };
  session: { id(): Promise<string> };
  store: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<unknown>;
    delete(key: string): Promise<unknown>;
  };
  tool: {
    register(tool: {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
    }): Promise<unknown>;
  };
  ui: { log(text: string): void; status(text: string | undefined): void };
}

/** One event, with the few fields that this mod reads. */
export interface ModEvent {
  /** `command.run`: what was typed after the command. */
  args?: string;
  /** `turn.complete`: set when a subagent's turn ended. */
  agentId?: string;
  /** `classic.SessionStart`: why a session started. */
  source?: string;
  /** `tool.call`: the argument of the answer tool. */
  text?: unknown;
}

export type Hook = (
  $: Mods,
  event: ModEvent,
  next: (event: ModEvent) => Promise<unknown>,
) => Promise<unknown>;

export interface On {
  (event: string, hook: Hook): unknown;
  (event: string, only: Record<string, unknown>, hook: Hook): unknown;
}
