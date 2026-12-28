import { useStore } from "@nanostores/react";
import { type RefObject, useState } from "react";
import { isAgentName, toAgentName } from "../../shared/agents.ts";
import { suggestAgentName } from "../../shared/threads.ts";
import type { AgentView, ChannelSummary } from "../../shared/types.ts";
import { agentStatus, pairingRequest } from "../agent.ts";
import { useAction } from "../hooks/useAction.ts";
import { useNow } from "../hooks/useNow.ts";
import { $state, changeChannel, unpairAgent, wakeAgent } from "../hub.ts";
import { fullTime } from "../time.ts";
import { CopyBox } from "./CopyBox.tsx";
import { PageLink } from "./Sidebar.tsx";

/** Which agent a channel wakes, and the session behind it. */
export function AgentDialog(props: {
  dialog: RefObject<HTMLDialogElement | null>;
  channel: ChannelSummary;
  agent: AgentView | null;
}) {
  const { dialog, channel, agent } = props;
  const { thread } = channel;
  const known = useStore($state)?.agents ?? [];
  const start = channel.agent ?? suggestAgentName(thread);
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? start;
  const { busy, problem, run } = useAction();
  const close = () => dialog.current?.close();
  const save = (next: string | null) =>
    run(async () => {
      await changeChannel(channel.id, { agent: next });
      setTyped(null);
      if (next === null) close();
    });
  return (
    <dialog
      ref={dialog}
      className="settings"
      aria-label="Agent"
      onClose={() => setTyped(null)}
      onClick={(event) => event.target === dialog.current && close()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save(name);
        }}
      >
        <h2>Agent for this channel</h2>
        <p className="hint">
          When you write {thread.source === "github" ? "here" : "in this thread"}, the hub wakes
          this agent. One agent can have several channels.
        </p>
        <label>
          Its name
          <input
            type="text"
            list="known-agents"
            maxLength={40}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={name}
            onChange={(event) => setTyped(toAgentName(event.target.value))}
          />
        </label>
        <datalist id="known-agents">
          {known.map((other) => (
            <option key={other.name} value={other.name} />
          ))}
        </datalist>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <div className="buttons">
          {name !== channel.agent && (
            <button type="submit" className="button primary" disabled={busy || !isAgentName(name)}>
              Save
            </button>
          )}
          <button type="button" className="button" onClick={close}>
            Close
          </button>
          {channel.agent !== null && (
            <button
              type="button"
              className="button quiet"
              disabled={busy}
              onClick={() => save(null)}
            >
              Wake nobody
            </button>
          )}
        </div>
        {agent && name === agent.name && channel.answerProblem !== null && (
          <p className="problem">
            {agent.name} can't answer through the hub, only on GitHub. {channel.answerProblem}
          </p>
        )}
        {agent && name === agent.name && (
          <>
            <hr />
            {agent.paired ? (
              <PairedSession agent={agent} />
            ) : (
              <>
                <p>
                  Is the session on your own computer? Type <code>/hub</code> there and open the
                  link that it shows.
                </p>
                <p>Is it in the cloud? Paste this to it:</p>
                <CopyBox text={pairingRequest(agent.name)} />
                <p className="hint">
                  Both need something installed once. It's under{" "}
                  <PageLink to="/connections">Connections</PageLink>.
                </p>
              </>
            )}
          </>
        )}
      </form>
    </dialog>
  );
}

function PairedSession({ agent }: { agent: AgentView }) {
  const now = useNow();
  const [removing, setRemoving] = useState(false);
  const { busy, problem, run } = useAction();
  const boxes = useStore($state)?.boxes ?? [];
  const status = agentStatus(agent, boxes, now);
  return (
    <>
      <p>
        {agent.name} is {status.text}.
      </p>
      {status.stuck && (
        <p className="hint">
          Your message is safe and waits. See <PageLink to="/connections">Connections</PageLink>.
        </p>
      )}
      {agent.wake?.problem && <p className="problem">{agent.wake.problem}</p>}
      {agent.paired && (
        <p className="hint">Paired on {fullTime(agent.paired.at)}. This doesn't expire.</p>
      )}
      <div className="buttons">
        <button
          type="button"
          className="button small"
          disabled={busy}
          onClick={() => run(() => wakeAgent(agent.name))}
        >
          Wake it again
        </button>
        <button
          type="button"
          className="button small danger"
          disabled={busy}
          onClick={() => (removing ? run(() => unpairAgent(agent.name)) : setRemoving(true))}
        >
          {removing ? "Yes, remove it" : "Remove pairing"}
        </button>
      </div>
      {removing && (
        <p className="hint">
          The session goes on without the hub. Your messages wait for the next one that pairs as{" "}
          {agent.name}.
        </p>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}
