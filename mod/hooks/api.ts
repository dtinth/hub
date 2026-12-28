/**
 * The small part of Claude Code's mods API that this mod uses. Claude Code's own declarations are a
 * megabyte that changes with every release, so they aren't kept here.
 */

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
  http: {
    fetch(
      url: string,
      init: {
        method: string;
        headers: Record<string, string>;
        body: string;
        timeoutMs: number;
        redirect: "manual";
      },
    ): Promise<{ status: number; ok: boolean; text: string }>;
  };
  process: { run(argv: readonly string[]): Promise<{ stdout: string }> };
  prompt: { submit(prompt: { text: string }): Promise<{ drop?: string | undefined }> };
  session: { id(): Promise<string>; cwd(): Promise<string> };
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
  /** `tool.call`: what Claude gave the tool. */
  channel?: unknown;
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
