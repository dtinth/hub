import { useStore } from "@nanostores/react";
import { type FormEvent, type ReactNode, useState } from "react";
import { isAgentName, toAgentName } from "../../shared/agents.ts";
import { suggestAgentName } from "../../shared/threads.ts";
import { readCode } from "../../shared/sessions.ts";
import type { PairingView } from "../../shared/types.ts";
import { useAction } from "../hooks/useAction.ts";
import { useNow } from "../hooks/useNow.ts";
import { $pairing, $state, approveBox, approveSession } from "../hub.ts";
import { openPath } from "../route.ts";
import { since } from "../time.ts";
import { BackIcon } from "./icons.tsx";
import { PageLink } from "./Sidebar.tsx";

/** Where this person lets a session or a box in, after it has shown them a code. */
export function Pair({ code }: { code: string | null }) {
  const pairing = useStore($pairing);
  return (
    <div className="form-pane">
      <PageLink to="/" className="back">
        <BackIcon /> Channels
      </PageLink>
      {code === null ? (
        <EnterCode />
      ) : pairing === null ? (
        <p className="hint" aria-busy="true">
          Looking for {code}…
        </p>
      ) : "problem" in pairing ? (
        <EnterCode problem={pairing.problem} />
      ) : pairing.kind === "box" ? (
        <ApproveBox pairing={pairing} />
      ) : (
        <ApproveSession pairing={pairing} />
      )}
    </div>
  );
}

function EnterCode({ problem }: { problem?: string }) {
  const [typed, setTyped] = useState("");
  const code = readCode(typed);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code !== null) openPath(`/pair/${code}`);
  };
  return (
    <form onSubmit={submit}>
      <h1>Pair with a code</h1>
      <p className="hint">
        Type <code>/hub</code> in a session of Claude Code on your computer. It shows a code.
      </p>
      <label>
        Code
        <input
          type="text"
          className="code-input"
          maxLength={12}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </label>
      <Problem text={problem ?? null} />
      <button type="submit" className="button primary" disabled={code === null}>
        Next
      </button>
    </form>
  );
}

function ApproveSession({ pairing }: { pairing: PairingView }) {
  const state = useStore($state);
  const now = useNow();
  const [chosen, setChosen] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const { busy, problem, run } = useAction();
  const channels = (state?.channels ?? []).filter(({ status }) => status === "open");
  const channel = channels.find(({ id }) => id === chosen);
  const start = channel && (channel.agent ?? suggestAgentName(channel.thread));
  const name = typed ?? start ?? "";
  const before = state?.agents.find((agent) => agent.name === name)?.paired;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(() => approveSession(pairing.code, chosen, name));
  };
  return (
    <form onSubmit={submit}>
      <h1>Pair this session?</h1>
      <Asked pairing={pairing}>
        A session of Claude Code on <strong>{pairing.box}</strong>
        {pairing.folder !== null && (
          <>
            , in <strong>{pairing.folder}</strong>
          </>
        )}
        , asked {since(pairing.askedAt, now)}.
      </Asked>
      <label>
        Channel
        <select required value={chosen} onChange={(event) => setChosen(event.target.value)}>
          <option value="">Choose one</option>
          {channels.map(({ id, name: title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {channel && (
        <label>
          The session's name in the hub
          <input
            type="text"
            maxLength={40}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={name}
            onChange={(event) => setTyped(toAgentName(event.target.value))}
          />
        </label>
      )}
      {before && (
        <p className="problem">
          {name} is a session {before.place === "cloud" ? "in the cloud" : `on ${before.box}`}. This
          one takes its place.
        </p>
      )}
      <p className="hint">
        What you write in the channel then starts a turn in this session. The pairing doesn't
        expire. You can remove it in the channel.
      </p>
      <Problem text={problem} />
      <button
        type="submit"
        className="button primary"
        disabled={busy || !channel || !isAgentName(name)}
      >
        Pair
      </button>
    </form>
  );
}

function ApproveBox({ pairing }: { pairing: PairingView }) {
  const now = useNow();
  const [name, setName] = useState("");
  const { busy, problem, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(() => approveBox(pairing.code, name));
  };
  return (
    <form onSubmit={submit}>
      <h1>Add this box?</h1>
      <Asked pairing={pairing}>
        The program on <strong>{pairing.box}</strong> asked {since(pairing.askedAt, now)}.
      </Asked>
      <label>
        Name
        <input
          type="text"
          maxLength={80}
          placeholder={pairing.box}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="hint">
        It gets what you write to sessions that it can wake, and starts them with it. This doesn't
        expire. You can remove it under Connections.
      </p>
      <Problem text={problem} />
      <button type="submit" className="button primary" disabled={busy}>
        Add the box
      </button>
    </form>
  );
}

/** Anyone can ask for a code and send this person its link, so the code has to be compared. */
function Asked({ pairing, children }: { pairing: PairingView; children: ReactNode }) {
  return (
    <>
      <p>{children}</p>
      <p>
        Go on only if your own computer shows this code:
        <strong className="code">{pairing.code}</strong>
      </p>
    </>
  );
}

function Problem({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="problem" role="alert">
      {text}
    </p>
  );
}
