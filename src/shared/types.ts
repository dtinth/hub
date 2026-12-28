/** What the server and the page say to each other. Times are epoch milliseconds. */

import type { OutboxState } from "./outbox.ts";
import type { ThreadRef } from "./threads.ts";
import type { WakeState } from "./wake.ts";

/** Whose move it is. `null` means that nobody the hub listens to has written yet. */
export type Turn = "agent" | "me" | null;

/** `me` is the one person who owns this hub, `agent` an account in AGENT_LOGINS, `other` anyone else. */
export type AuthorKind = "me" | "agent" | "other";

export type ThreadView = ThreadRef & {
  title: string;
  url: string;
  /** Always `open` and public on dev-null.sh. */
  state: "open" | "closed" | "merged";
  private: boolean;
};

export interface ChannelSummary {
  id: string;
  name: string;
  status: "open" | "done";
  turn: Turn;
  /** Messages by somebody else that this person has not opened yet. */
  unread: number;
  lastActivityAt: number | null;
  lastAuthor: string | null;
  lastExcerpt: string | null;
  /** Messages that GitHub or dev-null.sh has not confirmed. */
  unsent: number;
  /** The name of the agent that this channel wakes. */
  agent: string | null;
  /** Why the agent can't answer through the hub, if claw said no. It still can on GitHub. */
  answerProblem: string | null;
  thread: ThreadView;
}

/** An agent by name. The session behind the name can change, as when a coordinator is replaced. */
export interface AgentView {
  name: string;
  /** Null until a session has paired. `box` is set for a session on one of this person's boxes. */
  paired: {
    place: "cloud" | "box";
    box: string | null;
    at: number;
    /** Whether the session gets its messages itself, with the mod. */
    withMod: boolean;
    /** When such a session last said that it listens. */
    heardAt: number | null;
  } | null;
  /** The latest call that this agent got. */
  wake: { state: WakeState; at: number; problem: string | null } | null;
  /** When it last read its channels. */
  readAt: number | null;
}

/** A key that lets something other than the page in. The key itself is shown once, when it is made. */
export interface KeyView {
  id: number;
  kind: "connector" | "box";
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

/** Something that waits for this person to approve its code. It says all of this about itself. */
export interface PairingView {
  code: string;
  kind: "session" | "box";
  box: string;
  folder: string | null;
  askedAt: number;
}

/** One of this person's computers, as the program there describes it. */
export interface BoxView {
  /** The ID of its key. */
  id: number;
  name: string;
  /** Null until the program has run. */
  host: string | null;
  cloud: boolean;
  signedIn: boolean | null;
  signInEndsAt: number | null;
  /** When it last asked for calls. */
  seenAt: number | null;
}

/** An issue or pull request that has activity but no channel. */
export type OtherThread = ThreadView & {
  lastActivityAt: number;
  lastAuthor: string | null;
  lastExcerpt: string | null;
};

/** The only answer that ever holds a key. */
export interface NewKeyView {
  id: number;
  key: string;
}

export interface StateView {
  channels: ChannelSummary[];
  agents: AgentView[];
  boxes: BoxView[];
  other: OtherThread[];
}

export interface MessageView {
  id: number;
  author: string;
  authorKind: AuthorKind;
  body: string;
  /** Addresses of pictures that aren't part of the text. dev-null.sh keeps them apart. */
  images: string[];
  url: string;
  createdAt: number;
  edited: boolean;
  /** Set when somebody other than the author changed the text. */
  editedBy: string | null;
  deleted: boolean;
}

export interface OutboxView {
  id: string;
  sender: string;
  senderKind: "me" | "agent";
  body: string;
  state: Exclude<OutboxState, "sent">;
  error: string | null;
  createdAt: number;
}

export interface ChannelView {
  channel: ChannelSummary;
  messages: MessageView[];
  /** The newest message that this person has seen. */
  readUpTo: number;
  /** How many older messages were left out. */
  olderCount: number;
  outbox: OutboxView[];
}

export interface MeView {
  login: string;
  /** Null when no Sockudo is set up. The page then relies on its check every minute. */
  sockudo: { key: string; url: string; channel: string } | null;
  /** Whether a dev-null.sh thread can become a channel. */
  devNull: boolean;
}

/** The JSON body of every error answer. */
export interface ErrorView {
  error: string;
  /** `sign_in`: GitHub no longer takes the sign-in, so signing in again is what fixes it. */
  code?: "sign_in";
}
