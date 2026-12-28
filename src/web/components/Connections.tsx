import { useStore } from "@nanostores/react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { BoxView, KeyView, NewKeyView } from "../../shared/types.ts";
import { boxTrouble } from "../agent.ts";
import { useAction } from "../hooks/useAction.ts";
import { useNow } from "../hooks/useNow.ts";
import { $keys, $state, createKey, removeKey } from "../hub.ts";
import { since } from "../time.ts";
import { CopyBox } from "./CopyBox.tsx";
import { BackIcon } from "./icons.tsx";
import { PageLink } from "./Sidebar.tsx";

/** What may talk to the hub besides this page. */
export function Connections() {
  const keys = useStore($keys) ?? [];
  const boxes = useStore($state)?.boxes ?? [];
  return (
    <div className="connections">
      <PageLink to="/" className="back">
        <BackIcon /> Channels
      </PageLink>
      <div className="connections-inner">
        <h1>Connections</h1>
        <p className="hint">
          Nothing here expires, so your agents never have to sign in again. Remove one to end it.
        </p>
        <LocalSessions />
        <ClaudeConnector keys={keys.filter((key) => key.kind === "connector")} />
        <Boxes keys={keys.filter((key) => key.kind === "box")} boxes={boxes} />
      </div>
    </div>
  );
}

/** Each has its own pairing, so the channels show them, and there is no list here. */
function LocalSessions() {
  return (
    <Section
      title="Sessions on your computers"
      about="A mod for Claude Code brings them your messages. Install it once on each computer."
    >
      <ol>
        <li>
          Install the mod:
          <CopyBox text={INSTALL_MOD} />
        </li>
        <li>
          In a session that you start or resume after that, type <code>/hub</code>. It shows a code
          and a link to approve it. The mod looks for the hub at <code>https://hub.dt.in.th</code>.
          To change that, use <code>/plugin</code>.
        </li>
      </ol>
      <PageLink to="/pair" className="button">
        Enter a code
      </PageLink>
    </Section>
  );
}

const INSTALL_MOD =
  "claude plugin marketplace add dtinth/hub && claude plugin install hub-channel@dtinth-hub";

function ClaudeConnector({ keys }: { keys: KeyView[] }) {
  return (
    <Section
      title="Sessions in the cloud"
      about="One connector lets all of them pair, read and answer. A box below wakes them."
    >
      <KeyList keys={keys} />
      <NewKey>
        <li>
          In Claude, open{" "}
          <a
            href="https://claude.ai/customize/connectors"
            target="_blank"
            rel="noopener noreferrer"
          >
            your connectors
          </a>{" "}
          and add a custom one.
        </li>
        <li>
          Give it this address:
          <CopyBox text={`${location.origin}/mcp`} />
        </li>
        <li>
          For the sign-in, choose <strong>API key</strong> and paste the key, sent as{" "}
          <strong>Authorization: Bearer</strong>. If you only see request headers, add{" "}
          <code>authorization</code> with <code>Bearer</code>, a space and the key.
        </li>
      </NewKey>
    </Section>
  );
}

function Boxes({ keys, boxes }: { keys: KeyView[]; boxes: BoxView[] }) {
  const { origin } = location;
  return (
    <Section
      title="Your boxes"
      about="A small program on an always-on computer wakes the sessions in the cloud, and those there that have stopped."
    >
      <KeyList keys={keys} boxes={boxes} />
      <details className="steps" open={keys.length === 0}>
        <summary>Add a box</summary>
        <ol>
          <li>
            On the box, sign in to Claude Code with <code>claude auth login</code>, if it isn't yet.
          </li>
          <li>
            Get the program and set it up. It shows a code and a link to approve it:
            <CopyBox
              text={`curl -fsSO ${origin}/hub-box.mjs && node hub-box.mjs setup ${origin}`}
            />
          </li>
          <li>
            Try it. This page then says that the box is on:
            <CopyBox text="node hub-box.mjs run" />
          </li>
          <li>
            Keep it running, on Linux with systemd:
            <CopyBox text={KEEP_RUNNING} />
          </li>
        </ol>
      </details>
    </Section>
  );
}

const KEEP_RUNNING = [
  "mkdir -p ~/.config/systemd/user",
  "node hub-box.mjs service > ~/.config/systemd/user/hub-box.service",
  "systemctl --user enable --now hub-box",
  "loginctl enable-linger",
].join(" && ");

function KeyList({ keys, boxes }: { keys: KeyView[]; boxes?: BoxView[] }) {
  if (keys.length === 0) return null;
  return (
    <ul className="keys">
      {keys.map((key) => (
        <KeyRow key={key.id} entry={key} box={boxes?.find(({ id }) => id === key.id) ?? null} />
      ))}
    </ul>
  );
}

/** Makes a key and shows it once. `children` are the steps for it. */
function NewKey({ children }: { children: ReactNode }) {
  const [made, setMade] = useState<NewKeyView | null>(null);
  const [name, setName] = useState("");
  const { busy, problem, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(async () => {
      setMade(await createKey(name.trim() || "Claude"));
      setName("");
    });
  };
  if (made) {
    return (
      <div className="new-key">
        <p>
          <strong>Copy the key now.</strong> The hub can't show it again.
        </p>
        <CopyBox text={made.key} label="Copy key" />
        <ol>{children}</ol>
        <button type="button" className="button small" onClick={() => setMade(null)}>
          Done
        </button>
      </div>
    );
  }
  return (
    <>
      <form className="key-form" onSubmit={submit}>
        <label>
          Name of the new key
          <input
            type="text"
            maxLength={80}
            placeholder="Claude"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button type="submit" className="button" disabled={busy}>
          Make a key
        </button>
      </form>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

function Section(props: { title: string; about: string; children: ReactNode }) {
  return (
    <section>
      <h2>{props.title}</h2>
      <p className="hint">{props.about}</p>
      {props.children}
    </section>
  );
}

/** How a box is, or when a key was last used. */
function condition(entry: KeyView, box: BoxView | null, now: number): string {
  if (box) {
    const on = box.cloud ? "on, and wakes cloud sessions too" : "on";
    const text = boxTrouble(box, now)?.text ?? on;
    return box.host === null || box.host === box.name ? text : `${box.host}: ${text}`;
  }
  if (entry.lastUsedAt === null) return "never used";
  return now - entry.lastUsedAt < 2 * 60_000
    ? "in use"
    : `last used ${since(entry.lastUsedAt, now)}`;
}

function KeyRow({ entry, box }: { entry: KeyView; box: BoxView | null }) {
  const now = useNow();
  const [removing, setRemoving] = useState(false);
  const { busy, problem, run } = useAction();
  const remove = () => run(() => removeKey(entry.id));
  return (
    <li>
      <span>
        <strong>{entry.name}</strong>
        <span className="hint">{problem ?? condition(entry, box, now)}</span>
      </span>
      <button
        type="button"
        className="button small danger"
        disabled={busy}
        onClick={() => (removing ? remove() : setRemoving(true))}
      >
        {removing ? "Yes, remove it" : "Remove"}
        <span className="hidden"> {entry.name}</span>
      </button>
    </li>
  );
}
