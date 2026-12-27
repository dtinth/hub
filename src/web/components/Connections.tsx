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
          Keys don't expire, so your agents never have to sign in again. Remove one here to end it.
        </p>
        <ClaudeConnector keys={keys.filter((key) => key.kind === "connector")} />
        <Boxes keys={keys.filter((key) => key.kind === "box")} boxes={boxes} />
      </div>
    </div>
  );
}

function ClaudeConnector({ keys }: { keys: KeyView[] }) {
  return (
    <Section title="Claude" about="One connector lets all your sessions pair, read and answer.">
      <Keys kind="connector" keys={keys} suggestion="Claude">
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
      </Keys>
    </Section>
  );
}

function Boxes({ keys, boxes }: { keys: KeyView[]; boxes: BoxView[] }) {
  const { origin } = location;
  return (
    <Section
      title="Your boxes"
      about="A small program on an always-on computer wakes the sessions there, and those in the cloud."
    >
      <Keys kind="box" keys={keys} boxes={boxes} suggestion="Home lab">
        <li>
          On the box, sign in to Claude Code with <code>claude auth login</code>, if it isn't yet.
        </li>
        <li>
          Get the program and set it up. It asks for the key:
          <CopyBox text={`curl -fsSO ${origin}/hub-box.mjs && node hub-box.mjs setup ${origin}`} />
        </li>
        <li>
          Try it. This page then says that the box is on:
          <CopyBox text="node hub-box.mjs run" />
        </li>
        <li>
          Keep it running, on Linux with systemd:
          <CopyBox text={KEEP_RUNNING} />
        </li>
      </Keys>
    </Section>
  );
}

const KEEP_RUNNING = [
  "mkdir -p ~/.config/systemd/user",
  "node hub-box.mjs service > ~/.config/systemd/user/hub-box.service",
  "systemctl --user enable --now hub-box",
  "loginctl enable-linger",
].join(" && ");

/** The keys of one kind, and a way to make another. `children` are the steps for a new one. */
function Keys(props: {
  kind: KeyView["kind"];
  keys: KeyView[];
  boxes?: BoxView[];
  suggestion: string;
  children: ReactNode;
}) {
  const { kind, keys, boxes, suggestion } = props;
  const [made, setMade] = useState<NewKeyView | null>(null);
  const [name, setName] = useState("");
  const { busy, problem, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(async () => {
      setMade(await createKey(kind, name.trim() || suggestion));
      setName("");
    });
  };
  return (
    <>
      {keys.length > 0 && (
        <ul className="keys">
          {keys.map((key) => (
            <KeyRow
              key={key.id}
              entry={key}
              box={boxes?.find(({ id }) => id === key.id) ?? null}
              onRemoved={() => key.id === made?.id && setMade(null)}
            />
          ))}
        </ul>
      )}
      {made ? (
        <div className="new-key">
          <p>
            <strong>Copy the key now.</strong> The hub can't show it again.
          </p>
          <CopyBox text={made.key} label="Copy key" />
          <ol>{props.children}</ol>
          <button type="button" className="button small" onClick={() => setMade(null)}>
            Done
          </button>
        </div>
      ) : (
        <form className="key-form" onSubmit={submit}>
          <label>
            {kind === "box" ? "Name of the new box" : "Name of the new key"}
            <input
              type="text"
              maxLength={80}
              placeholder={suggestion}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button type="submit" className="button" disabled={busy}>
            {kind === "box" ? "Add a box" : "Make a key"}
          </button>
        </form>
      )}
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

function KeyRow(props: { entry: KeyView; box: BoxView | null; onRemoved: () => void }) {
  const { entry, box, onRemoved } = props;
  const now = useNow();
  const [removing, setRemoving] = useState(false);
  const { busy, problem, run } = useAction();
  const remove = () =>
    run(async () => {
      await removeKey(entry.id);
      onRemoved();
    });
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
