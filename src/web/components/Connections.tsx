import { useStore } from "@nanostores/react";
import { type FormEvent, type ReactNode, useState } from "react";
import type { KeyView, NewKeyView } from "../../shared/types.ts";
import { useAction } from "../hooks/useAction.ts";
import { useNow } from "../hooks/useNow.ts";
import { $keys, createKey, removeKey } from "../hub.ts";
import { ago } from "../time.ts";
import { CopyBox } from "./CopyBox.tsx";
import { BackIcon } from "./icons.tsx";
import { PageLink } from "./Sidebar.tsx";

/** What may talk to the hub besides this page. */
export function Connections() {
  const keys = useStore($keys);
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
        <ClaudeConnector keys={(keys ?? []).filter((key) => key.kind === "connector")} />
      </div>
    </div>
  );
}

function ClaudeConnector({ keys }: { keys: KeyView[] }) {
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
  return (
    <Section title="Claude" about="One connector lets all your sessions pair, read and answer.">
      <KeyList keys={keys} onRemoved={(id) => id === made?.id && setMade(null)} />
      {made ? (
        <div className="new-key">
          <p>
            <strong>Copy the key now.</strong> The hub can't show it again.
          </p>
          <CopyBox text={made.key} label="Copy key" />
          <ol>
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
          </ol>
          <button type="button" className="button small" onClick={() => setMade(null)}>
            Done
          </button>
        </div>
      ) : (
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
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </Section>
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

function KeyList(props: { keys: KeyView[]; onRemoved: (id: number) => void }) {
  if (props.keys.length === 0) return null;
  return (
    <ul className="keys">
      {props.keys.map((key) => (
        <KeyRow key={key.id} entry={key} onRemoved={() => props.onRemoved(key.id)} />
      ))}
    </ul>
  );
}

function KeyRow({ entry, onRemoved }: { entry: KeyView; onRemoved: () => void }) {
  const now = useNow();
  const [removing, setRemoving] = useState(false);
  const { busy, problem, run } = useAction();
  const used =
    entry.lastUsedAt === null
      ? "never used"
      : now - entry.lastUsedAt < 2 * 60_000
        ? "in use"
        : `last used ${ago(entry.lastUsedAt, now)} ago`;
  const remove = () =>
    run(async () => {
      await removeKey(entry.id);
      onRemoved();
    });
  return (
    <li>
      <span>
        <strong>{entry.name}</strong>
        <span className="hint">{problem ?? used}</span>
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
