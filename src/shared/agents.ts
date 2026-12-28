/** Names and addresses of agents. Both end up in commands on this person's computers, so they are strict. */

/** Small letters, digits and hyphens, so a name can stand in a prompt without saying anything else. */
export function isAgentName(value: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(value);
}

/** Helps while this person types one. */
export function toAgentName(typed: string): string {
  return typed.toLowerCase().replace(/[\s_]/g, "-");
}

/** A name to start from, such as `claw-12` for `dtinth/claw#12`. */
export function suggestAgentName(repo: string, number: number): string {
  const name = (repo.split("/")[1] ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return `${name.slice(0, 28)}-${number}`.replace(/^-+/, "");
}

/** Where a session runs: in Claude's cloud, or on one of this person's own boxes. */
export type Place = { kind: "cloud" } | { kind: "box"; box: string };

export function isBoxName(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/.test(value);
}

/** The IDs that Claude Code gives its sessions: `session_…` or `cse_…` in the cloud, a UUID on a box. */
export function isSessionId(kind: Place["kind"], value: string): boolean {
  return kind === "cloud"
    ? /^(?:session|cse)_[A-Za-z0-9]{8,64}$/.test(value)
    : /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}
