import { useStore } from "@nanostores/react";
import type { MouseEvent, ReactNode } from "react";
import type { BoxView, ChannelSummary, MeView, OtherThread } from "../../shared/types.ts";
import { agentStatus, boxTrouble } from "../agent.ts";
import { $live, $reachable, $state, $unsaved, signOut } from "../hub.ts";
import { $route, openPath } from "../route.ts";
import { ago, silence } from "../time.ts";
import { LockIcon, PlusIcon } from "./icons.tsx";
import { useNow } from "../hooks/useNow.ts";

/** A link that changes the screen without loading the page again. */
export function PageLink(props: { to: string; className?: string; children: ReactNode }) {
  const open = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    openPath(props.to);
  };
  const route = useStore($route);
  const here = route.screen === "channel" && props.to === `/c/${route.id}`;
  return (
    <a
      href={props.to}
      className={props.className}
      onClick={open}
      aria-current={here ? "page" : undefined}
    >
      {props.children}
    </a>
  );
}

export function Sidebar({ me }: { me: MeView }) {
  const state = useStore($state);
  const channels = state?.channels ?? [];
  const open = channels.filter((channel) => channel.status === "open");
  const mine = open.filter((channel) => channel.turn === "me");
  const agents = open.filter((channel) => channel.turn === "agent");
  const quiet = open.filter((channel) => channel.turn === null);
  const done = channels.filter((channel) => channel.status === "done");
  return (
    <nav className="sidebar" aria-label="Channels">
      <header className="sidebar-top">
        <h1>hub</h1>
        <PageLink to="/new" className="button small">
          <PlusIcon /> New
        </PageLink>
      </header>
      <div className="sidebar-list">
        {state && channels.length === 0 && (
          <p className="hint">
            No channels yet. Add one for an issue where you and an agent talk, and only that shows
            here.
          </p>
        )}
        <Group title="Your turn" channels={mine} className="mine" />
        <Group title="Agent's turn" channels={agents} />
        <Group title="Nobody has started" channels={quiet} />
        <Folded title="Done" count={done.length}>
          {done.map((channel) => (
            <ChannelRow key={channel.id} channel={channel} />
          ))}
        </Folded>
        <Folded title="Other activity" count={state?.other.length ?? 0}>
          <p className="hint">Tap one to make it a channel.</p>
          {state?.other.map((thread) => (
            <OtherRow key={`${thread.repo}#${thread.number}`} thread={thread} />
          ))}
        </Folded>
      </div>
      <BoxTroubles boxes={state?.boxes ?? []} />
      <Footer me={me} />
    </nav>
  );
}

/** Agents sleep on while a box needs something, so this shows wherever the list does. */
function BoxTroubles({ boxes }: { boxes: BoxView[] }) {
  const now = useNow();
  return boxes.map((box) => {
    const trouble = box.seenAt !== null && boxTrouble(box, now);
    return (
      trouble && (
        <PageLink key={box.id} to="/connections" className="box-trouble">
          {box.name}: {trouble.text}
        </PageLink>
      )
    );
  });
}

function Group(props: { title: string; channels: ChannelSummary[]; className?: string }) {
  if (props.channels.length === 0) return null;
  return (
    <section className={`group ${props.className ?? ""}`}>
      <h2>
        {props.title} <span className="count">{props.channels.length}</span>
      </h2>
      {props.channels.map((channel) => (
        <ChannelRow key={channel.id} channel={channel} />
      ))}
    </section>
  );
}

function Folded(props: { title: string; count: number; children: ReactNode }) {
  if (props.count === 0) return null;
  return (
    <details className="group folded">
      <summary>
        <h2>
          {props.title} <span className="count">{props.count}</span>
        </h2>
      </summary>
      {props.children}
    </details>
  );
}

function ChannelRow({ channel }: { channel: ChannelSummary }) {
  const now = useNow();
  const unsaved = useStore($unsaved).some((message) => message.channelId === channel.id);
  const silent = channel.turn === "agent" ? silence(channel.lastActivityAt, now) : null;
  const unsent = channel.unsent > 0 || unsaved;
  const state = useStore($state);
  const agent = state?.agents.find(({ name }) => name === channel.agent);
  const called = agent?.wake?.state === "waiting" || agent?.wake?.state === "failed";
  const asleep = agent && called && agentStatus(agent, state?.boxes ?? [], now).stuck;
  return (
    <PageLink to={`/c/${channel.id}`} className={`row ${channel.unread > 0 ? "unread" : ""}`}>
      <span className="row-top">
        <strong>{channel.name}</strong>
        {channel.thread.private && <LockIcon />}
        {channel.lastActivityAt !== null && <time>{ago(channel.lastActivityAt, now)}</time>}
        {channel.unread > 0 && (
          <span className="badge" aria-label={`${channel.unread} unread`}>
            {channel.unread}
          </span>
        )}
      </span>
      {unsent ? (
        <span className="row-note">A message hasn't been sent</span>
      ) : asleep && channel.turn === "agent" ? (
        <span className="row-note">{channel.agent} couldn't be woken</span>
      ) : silent ? (
        <span className="row-note">Silent for {silent}</span>
      ) : (
        <span className="row-text">{channel.lastExcerpt || channel.thread.title}</span>
      )}
    </PageLink>
  );
}

function OtherRow({ thread }: { thread: OtherThread }) {
  const now = useNow();
  const kind = thread.kind === "pull" ? "pull" : "issues";
  return (
    <PageLink to={`/${thread.repo}/${kind}/${thread.number}`} className="row">
      <span className="row-top">
        <strong>{thread.title}</strong>
        {thread.private && <LockIcon />}
        <time>{ago(thread.lastActivityAt, now)}</time>
      </span>
      <span className="row-text">
        {thread.repo}#{thread.number}
      </span>
    </PageLink>
  );
}

function Footer({ me }: { me: MeView }) {
  const reachable = useStore($reachable);
  const live = useStore($live);
  const text = !reachable
    ? "The hub isn't answering"
    : live === "on"
      ? "Live"
      : "Checks every minute";
  return (
    <footer className="sidebar-foot">
      <span className="live" data-state={!reachable ? "down" : live} role="status">
        {text}
      </span>
      <PageLink to="/connections" className="plain">
        Connections
      </PageLink>
      <button type="button" className="plain" onClick={() => void signOut()}>
        Sign out {me.login}
      </button>
    </footer>
  );
}
