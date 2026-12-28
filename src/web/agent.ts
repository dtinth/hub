/** What the page says about agents and boxes, in a few words. */
import { BOX_OFF_AFTER_MS } from "../shared/calls.ts";
import { LISTENING_FOR_MS } from "../shared/sessions.ts";
import type { AgentView, BoxView } from "../shared/types.ts";
import type { WakeState } from "../shared/wake.ts";
import { since } from "./time.ts";

export interface Status {
  text: string;
  /** True when nothing will happen until this person does something. */
  stuck: boolean;
}

/** Say so this long before a sign-in ends, because only this person can renew it. */
const SOON_MS = 7 * 24 * 60 * 60_000;
/** The page's own news may be a minute old. */
const LISTENING_SHOWN_MS = LISTENING_FOR_MS + 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** How a box is. Null means that all is well, and there is nothing to say. */
export function boxTrouble(box: BoxView, now: number): Status | null {
  if (box.seenAt === null) return { text: "not set up yet", stuck: true };
  if (now - box.seenAt > BOX_OFF_AFTER_MS) {
    return { text: `off, last seen ${since(box.seenAt, now)}`, stuck: true };
  }
  if (box.signedIn === false) return { text: "signed out of Claude", stuck: true };
  if (box.signInEndsAt !== null && box.signInEndsAt - now < SOON_MS) {
    const days = Math.floor((box.signInEndsAt - now) / DAY_MS);
    const when = days < 1 ? "within a day" : days === 1 ? "in a day" : `in ${days} days`;
    return { text: `its Claude sign-in ends ${when}`, stuck: false };
  }
  return null;
}

/** Whether the session has the mod and gets its messages by itself right now. */
export function isListening({ paired }: AgentView, now: number): boolean {
  return paired !== null && paired.heardAt !== null && now - paired.heardAt < LISTENING_SHOWN_MS;
}

/** Why no call can get to this agent's session right now, or null when one can. */
function outOfReach(agent: AgentView, boxes: BoxView[], now: number): string | null {
  const { paired } = agent;
  if (!paired || isListening(agent, now)) return null;
  const candidates = boxes.filter((box) =>
    paired.place === "cloud" ? box.cloud : box.host === paired.box,
  );
  const troubles = candidates.map((box) => ({ box, trouble: boxTrouble(box, now) }));
  if (troubles.some(({ trouble }) => !trouble?.stuck)) return null;
  const [first] = troubles;
  if (first) return `${first.box.name} is ${first.trouble?.text}`;
  if (paired.withMod) return `its session on ${paired.box} isn't running`;
  return paired.place === "cloud"
    ? "no box wakes cloud sessions yet"
    : `the hub doesn't know the box ${paired.box}`;
}

export function agentStatus(agent: AgentView, boxes: BoxView[], now: number): Status {
  const { paired, wake, readAt } = agent;
  if (!paired) return { text: "not paired yet", stuck: true };
  const where = paired.place === "cloud" ? "in the cloud" : `on ${paired.box}`;
  const state = wake?.state ?? "read";
  const obstacle = state === "waiting" ? outOfReach(agent, boxes, now) : null;
  if (obstacle !== null) return { text: `can't be woken, because ${obstacle}`, stuck: true };
  const words: Record<WakeState, string> = {
    waiting: wake?.problem == null ? ", waiting to be woken" : ", will be tried again",
    ringing: ", waking up",
    rung: `, woken ${since(wake?.at ?? now, now)}`,
    failed: ", couldn't be woken",
    read: isListening(agent, now)
      ? ", listening"
      : readAt === null
        ? ""
        : `, looked in ${since(readAt, now)}`,
  };
  return { text: where + words[state], stuck: state === "failed" };
}

/** What to paste into a session so that it pairs. */
export function pairingRequest(name: string): string {
  return `Pair with my hub as ${name}, using the hub connector's pair tool.`;
}
