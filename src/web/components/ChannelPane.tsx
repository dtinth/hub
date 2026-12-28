import { useStore } from "@nanostores/react";
import { Fragment, useRef, useState } from "react";
import { parseQuickReplies } from "../../shared/text.ts";
import { SITE_NAMES, threadLabel } from "../../shared/threads.ts";
import type { ChannelView } from "../../shared/types.ts";
import {
  $channel,
  $channelProblem,
  $gitHubSignedOut,
  $state,
  $unsaved,
  changeChannel,
  refreshFromSite,
  removeChannel,
} from "../hub.ts";
import { useFollowEnd } from "../hooks/useFollowEnd.ts";
import { useMarkRead } from "../hooks/useMarkRead.ts";
import { agentStatus } from "../agent.ts";
import { silence } from "../time.ts";
import { AgentDialog } from "./AgentDialog.tsx";
import { AnswerOnSite } from "./AnswerOnSite.tsx";
import { Composer } from "./Composer.tsx";
import { BackIcon, DoneIcon, DownIcon, LockIcon, MoreIcon, OutIcon } from "./icons.tsx";
import { Message, Pending } from "./Message.tsx";
import { PageLink } from "./Sidebar.tsx";
import { useAction } from "../hooks/useAction.ts";
import { useNow } from "../hooks/useNow.ts";

export function ChannelPane({ id }: { id: string }) {
  const view = useStore($channel);
  const problem = useStore($channelProblem);
  if (problem) {
    return (
      <div className="blank">
        <p>{problem}</p>
        <PageLink to="/" className="button">
          Back to channels
        </PageLink>
      </div>
    );
  }
  if (!view || view.channel.id !== id) return <div className="blank" aria-busy="true" />;
  return <Conversation view={view} />;
}

function Conversation({ view }: { view: ChannelView }) {
  const { channel, messages, outbox } = view;
  const { thread } = channel;
  const onGitHub = thread.source === "github";
  const unsaved = useStore($unsaved).filter(
    // The hub may list a message that this device hasn't let go of yet.
    (message) => message.channelId === channel.id && !outbox.some(({ id }) => id === message.id),
  );
  const gitHubSignedOut = useStore($gitHubSignedOut);
  // Where the news began when this channel was opened. It stays there while the channel is open.
  const [newsAfter] = useState(view.readUpTo);
  const newsStart = messages.find(
    (message) => message.id > newsAfter && message.authorKind !== "me" && !message.deleted,
  );
  const { scroller, firstNew, atEnd, onScroll, toEnd, stayAtEnd } = useFollowEnd(
    messages.length + outbox.length + unsaved.length,
  );
  useMarkRead(view);

  const latest = messages.at(-1);
  const quickReplies =
    onGitHub && latest?.authorKind === "agent" && outbox.length + unsaved.length === 0
      ? parseQuickReplies(latest.body)
      : [];

  return (
    <div className="channel">
      <ChannelTop view={view} />
      <div className="messages" ref={scroller} onScroll={onScroll}>
        <div className="messages-inner">
          {view.olderCount > 0 && (
            <a className="older" href={thread.url} target="_blank" rel="noopener noreferrer">
              {view.olderCount} older messages are on {SITE_NAMES[thread.source]}
            </a>
          )}
          {messages.map((message) => (
            <Fragment key={message.id}>
              {message === newsStart && (
                <div className="divider" ref={firstNew}>
                  New
                </div>
              )}
              <Message message={message} thread={thread} />
            </Fragment>
          ))}
          {[...outbox, ...unsaved].map((message) => (
            <Pending key={message.id} message={message} thread={thread} />
          ))}
        </div>
      </div>
      {!atEnd && (
        <button type="button" className="to-end" onClick={() => toEnd("smooth")}>
          <DownIcon /> Latest
        </button>
      )}
      {onGitHub && gitHubSignedOut && (
        <p className="banner" role="alert">
          GitHub no longer takes your sign-in, so nothing can be sent.{" "}
          <a href={`/auth/login?next=/c/${channel.id}`}>Sign in again</a>
        </p>
      )}
      {onGitHub ? (
        <Composer
          channelId={channel.id}
          label={threadLabel(thread)}
          isPrivate={thread.private}
          quickReplies={quickReplies}
          onSent={stayAtEnd}
        />
      ) : (
        <AnswerOnSite url={latest?.url || thread.url} />
      )}
    </div>
  );
}

function ChannelTop({ view }: { view: ChannelView }) {
  const { channel } = view;
  const { thread } = channel;
  const now = useNow();
  const menu = useRef<HTMLDialogElement>(null);
  const agentDialog = useRef<HTMLDialogElement>(null);
  const state = useStore($state);
  const agent = state?.agents.find(({ name }) => name === channel.agent) ?? null;
  const status = agent && agentStatus(agent, state?.boxes ?? [], now);
  const { busy, problem, run } = useAction();
  const done = channel.status === "done";
  const silent = channel.turn === "agent" ? silence(channel.lastActivityAt, now) : null;
  const turn = done
    ? "Done"
    : channel.turn === "me"
      ? "Your turn"
      : channel.turn === "agent"
        ? silent
          ? `Agent silent for ${silent}`
          : "Agent's turn"
        : "Nobody has started";
  return (
    <header className="channel-top">
      <PageLink to="/" className="back icon-button">
        <BackIcon />
        <span className="hidden">Channels</span>
      </PageLink>
      <div className="channel-title">
        <h1>{channel.name}</h1>
        <p>
          <span className="turn" data-turn={done ? "done" : channel.turn}>
            {turn}
          </span>
          <a href={thread.url} target="_blank" rel="noopener noreferrer">
            {thread.private && <LockIcon />}
            {threadLabel(thread)}
            {thread.state !== "open" && ` (${thread.state})`}
            <OutIcon />
          </a>
          <button
            type="button"
            className="plain agent"
            data-stuck={status?.stuck || undefined}
            onClick={() => agentDialog.current?.showModal()}
          >
            {status ? `${channel.agent}: ${status.text}` : (channel.agent ?? "Choose an agent")}
          </button>
        </p>
      </div>
      <button
        type="button"
        className="button small"
        disabled={busy}
        onClick={() => run(() => changeChannel(channel.id, { status: done ? "open" : "done" }))}
      >
        {done ? (
          "Reopen"
        ) : (
          <>
            <DoneIcon /> Done
          </>
        )}
      </button>
      <button type="button" className="icon-button" onClick={() => menu.current?.showModal()}>
        <MoreIcon />
        <span className="hidden">Channel settings</span>
      </button>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <Settings dialog={menu} view={view} />
      <AgentDialog dialog={agentDialog} channel={channel} agent={agent} />
    </header>
  );
}

function Settings(props: { dialog: React.RefObject<HTMLDialogElement | null>; view: ChannelView }) {
  const { dialog, view } = props;
  const { channel } = view;
  const [name, setName] = useState(channel.name);
  const [removing, setRemoving] = useState(false);
  const { busy, problem, run } = useAction();
  const close = () => dialog.current?.close();
  return (
    <dialog
      ref={dialog}
      className="settings"
      aria-label="Channel settings"
      onClose={() => {
        setName(channel.name);
        setRemoving(false);
      }}
      onClick={(event) => event.target === dialog.current && close()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          run(async () => {
            await changeChannel(channel.id, { name });
            close();
          });
        }}
      >
        <h2>{channel.thread.title}</h2>
        <label>
          Channel name
          <input
            type="text"
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="buttons">
          <button type="submit" className="button primary" disabled={busy || name.trim() === ""}>
            Save
          </button>
          <button type="button" className="button" onClick={close}>
            Cancel
          </button>
        </div>
        <hr />
        <div className="buttons">
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await refreshFromSite(true);
                close();
              })
            }
          >
            Read it all from {SITE_NAMES[channel.thread.source]} again
          </button>
          <button
            type="button"
            className="button small danger"
            disabled={busy}
            onClick={() => (removing ? run(() => removeChannel(channel.id)) : setRemoving(true))}
          >
            {removing ? "Yes, remove it" : "Remove channel"}
          </button>
        </div>
        {removing && (
          <p className="hint">The conversation stays on {SITE_NAMES[channel.thread.source]}.</p>
        )}
      </form>
    </dialog>
  );
}
