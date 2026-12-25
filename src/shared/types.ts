/** What the server and the page say to each other. Times are epoch milliseconds. */

/** Whose move it is. `null` means that nobody the hub listens to has written yet. */
export type Turn = "agent" | "me" | null;

/** `me` is the one person who owns this hub, `agent` an account in AGENT_LOGINS, `other` anyone else. */
export type AuthorKind = "me" | "agent" | "other";

export interface ThreadView {
  source: "github";
  repo: string;
  number: number;
  kind: "issue" | "pull";
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  private: boolean;
}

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
  /** Messages that GitHub has not confirmed. */
  unsent: number;
  thread: ThreadView;
}

/** An issue or pull request that has activity but no channel. */
export interface OtherThread extends ThreadView {
  lastActivityAt: number;
  lastAuthor: string | null;
  lastExcerpt: string | null;
}

export interface StateView {
  channels: ChannelSummary[];
  other: OtherThread[];
}

export interface MessageView {
  id: number;
  author: string;
  authorKind: AuthorKind;
  body: string;
  url: string;
  createdAt: number;
  edited: boolean;
  /** Set when somebody other than the author changed the text. */
  editedBy: string | null;
  deleted: boolean;
}

/**
 * - `queued`: saved, not tried yet.
 * - `sending`: GitHub has been asked.
 * - `unsure`: GitHub didn't answer in time, so the comment may or may not be there.
 * - `failed`: GitHub refused it. `error` says why.
 */
export type OutboxState = "queued" | "sending" | "unsure" | "failed";

export interface OutboxView {
  id: string;
  sender: string;
  senderKind: "me" | "agent";
  body: string;
  state: OutboxState;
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
}

/** The JSON body of every error answer. */
export interface ErrorView {
  error: string;
  /** `sign_in`: GitHub no longer takes the sign-in, so signing in again is what fixes it. */
  code?: "sign_in";
}
