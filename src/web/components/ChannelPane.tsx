import { useStore } from "@nanostores/react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseQuickReplies } from "../../shared/text.ts";
import type { ChannelView } from "../../shared/types.ts";
import {
  $channel,
  $channelProblem,
  $gitHubSignedOut,
  $unsaved,
  changeChannel,
  markRead,
  refreshFromGitHub,
  removeChannel,
} from "../hub.ts";
import { silence } from "../time.ts";
import { Composer } from "./Composer.tsx";
import { BackIcon, DoneIcon, DownIcon, LockIcon, MoreIcon, OutIcon } from "./icons.tsx";
import { Message, Pending } from "./Message.tsx";
import { PageLink } from "./Sidebar.tsx";
import { useAction } from "./useAction.ts";
import { useNow } from "./useNow.ts";

/** Within this many pixels of the end, new messages keep the end in view. */
const NEAR_END = 120;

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
  const unsaved = useStore($unsaved).filter(
    // The hub may list a message that this device hasn't let go of yet.
    (message) => message.channelId === channel.id && !outbox.some(({ id }) => id === message.id),
  );
  const gitHubSignedOut = useStore($gitHubSignedOut);
  const scroller = useRef<HTMLDivElement>(null);
  const divider = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  // Where the news began when this channel was opened. It stays there while the channel is open.
  const [newsAfter] = useState(view.readUpTo);
  const firstNew = messages.find(
    (message) => message.id > newsAfter && message.authorKind !== "me" && !message.deleted,
  );
  const lastId = messages.reduce((highest, message) => Math.max(highest, message.id), 0);
  const count = messages.length + outbox.length + unsaved.length;

  const toEnd = (behavior: ScrollBehavior) => {
    const element = scroller.current;
    element?.scrollTo({ top: element.scrollHeight, behavior });
  };

  // Start at the first new message, or at the end when nothing is new.
  useLayoutEffect(() => {
    if (divider.current) divider.current.scrollIntoView({ block: "start" });
    else toEnd("instant");
  }, []);

  const shown = useRef(count);
  useLayoutEffect(() => {
    if (count > shown.current && atEnd) toEnd("smooth");
    shown.current = count;
  }, [count, atEnd]);

  // Pictures and fonts arrive late and push the end away, so follow it.
  useEffect(() => {
    const element = scroller.current;
    const content = element?.firstElementChild;
    if (!element || !content || !atEnd) return;
    const observer = new ResizeObserver(() => toEnd("instant"));
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  }, [atEnd]);

  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === "visible" && lastId > view.readUpTo) {
        void markRead(channel.id, lastId);
      }
    };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [channel.id, lastId, view.readUpTo]);

  const latest = messages.at(-1);
  const quickReplies =
    latest?.authorKind === "agent" && outbox.length + unsaved.length === 0
      ? parseQuickReplies(latest.body)
      : [];

  return (
    <div className="channel">
      <ChannelTop view={view} />
      <div
        className="messages"
        ref={scroller}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          setAtEnd(scrollHeight - scrollTop - clientHeight < NEAR_END);
        }}
      >
        <div className="messages-inner">
          {view.olderCount > 0 && (
            <a className="older" href={thread.url} target="_blank" rel="noopener noreferrer">
              {view.olderCount} older messages are on GitHub
            </a>
          )}
          {messages.map((message) => (
            <Fragment key={message.id}>
              {message === firstNew && (
                <div className="divider" ref={divider}>
                  New
                </div>
              )}
              <Message message={message} repo={thread.repo} />
            </Fragment>
          ))}
          {[...outbox, ...unsaved].map((message) => (
            <Pending key={message.id} message={message} repo={thread.repo} />
          ))}
        </div>
      </div>
      {!atEnd && (
        <button type="button" className="to-end" onClick={() => toEnd("smooth")}>
          <DownIcon /> Latest
        </button>
      )}
      {gitHubSignedOut && (
        <p className="banner" role="alert">
          GitHub no longer takes your sign-in, so nothing can be sent.{" "}
          <a href={`/auth/login?next=/c/${channel.id}`}>Sign in again</a>
        </p>
      )}
      <Composer
        channelId={channel.id}
        thread={thread}
        quickReplies={quickReplies}
        onSent={() => setAtEnd(true)}
      />
    </div>
  );
}

function ChannelTop({ view }: { view: ChannelView }) {
  const { channel } = view;
  const { thread } = channel;
  const now = useNow();
  const menu = useRef<HTMLDialogElement>(null);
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
        <h2>{channel.name}</h2>
        <p>
          <span className="turn" data-turn={done ? "done" : channel.turn}>
            {turn}
          </span>
          <a href={thread.url} target="_blank" rel="noopener noreferrer">
            {thread.private && <LockIcon />}
            {thread.repo}#{thread.number}
            {thread.state !== "open" && ` (${thread.state})`}
            <OutIcon />
          </a>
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
                await refreshFromGitHub(true);
                close();
              })
            }
          >
            Read it all from GitHub again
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
        {removing && <p className="hint">The conversation stays on GitHub.</p>}
      </form>
    </dialog>
  );
}
