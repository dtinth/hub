/** What the page says about an agent, in a few words. */
import type { AgentView } from "../shared/types.ts";
import type { WakeState } from "../shared/wake.ts";
import { ago } from "./time.ts";

export interface AgentStatus {
  text: string;
  /** True when nothing will happen until this person does something. */
  stuck: boolean;
}

export function agentStatus(agent: AgentView, now: number): AgentStatus {
  const { paired, wake, readAt } = agent;
  if (!paired) return { text: "not paired yet", stuck: true };
  const where = paired.place === "cloud" ? "in the cloud" : `on ${paired.box}`;
  const when = (at: number) => (now - at < 60_000 ? "just now" : `${ago(at, now)} ago`);
  const words: Record<WakeState, string> = {
    waiting: ", waiting to be woken",
    ringing: ", waking up",
    rung: `, woken ${when(wake?.at ?? now)}`,
    failed: ", couldn't be woken",
    read: readAt === null ? "" : `, looked in ${when(readAt)}`,
  };
  const state = wake?.state ?? "read";
  return { text: where + words[state], stuck: state === "failed" };
}

/** What to paste into a session so that it pairs. */
export function pairingRequest(name: string): string {
  return `Pair with my hub as ${name}, using the hub connector's pair tool.`;
}
