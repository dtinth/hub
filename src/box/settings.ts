/** What setup asks for, in a file that only this person can read. */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Settings {
  url: string;
  key: string;
  /** Whether this box wakes the sessions in the cloud, too. */
  cloud: boolean;
}

export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env["XDG_CONFIG_HOME"] || join(homedir(), ".config"), "hub-box", "settings.json");
}

/** Null until setup has run. */
export function readSettings(path: string): Settings | null {
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (typeof file !== "object" || file === null) return null;
  const { url, key, cloud }: Partial<Record<keyof Settings, unknown>> = file;
  return typeof url === "string" && typeof key === "string"
    ? { url, key, cloud: cloud === true }
    : null;
}

export function writeSettings(path: string, settings: Settings): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  // The mode above only counts for a new file.
  chmodSync(path, 0o600);
}

/** The hub's address without anything after the host. Plain HTTP would show the key to the network. */
export function hubAddress(typed: string): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//.test(typed) ? typed : `https://${typed}`);
  } catch {
    return null;
  }
  const here = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return url.protocol === "https:" || here ? url.origin : null;
}

/**
 * A service for systemd. `KillMode=process` matters: a session that this program continues may run
 * below it, and it must go on when the program restarts.
 */
export function serviceUnit(options: { node: string; program: string; path: string }): string {
  const quote = (value: string) => `"${value.replace(/["\\]/g, "\\$&").replaceAll("%", "%%")}"`;
  return `[Unit]
Description=Wakes Claude sessions for the hub

[Service]
ExecStart=${quote(options.node)} ${quote(options.program)} run
Environment=${quote(`PATH=${options.path}`)}
WorkingDirectory=%h
KillMode=process
TimeoutStopSec=5min
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;
}
