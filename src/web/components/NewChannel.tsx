import { type FormEvent, useState } from "react";
import type { ThreadRef } from "../../shared/text.ts";
import { parseThreadRef } from "../../shared/text.ts";
import { createChannel } from "../hub.ts";
import { PageLink } from "./Sidebar.tsx";
import { BackIcon } from "./icons.tsx";
import { useAction } from "../hooks/useAction.ts";

export function NewChannel({ thread }: { thread?: ThreadRef }) {
  const [typed, setTyped] = useState("");
  const [name, setName] = useState("");
  const { busy, problem, run } = useAction();
  const link = thread ? `${thread.repo}#${thread.number}` : typed;
  const ref = parseThreadRef(link);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(() => createChannel(link, name));
  };
  return (
    <div className="new-channel-pane">
      <PageLink to="/" className="back">
        <BackIcon /> Channels
      </PageLink>
      <form onSubmit={submit}>
        <h1>{thread ? "Make this a channel?" : "New channel"}</h1>
        {thread ? (
          <p className="hint">
            {thread.repo}#{thread.number} doesn't have a channel yet.
          </p>
        ) : (
          <label>
            GitHub issue or pull request
            <input
              type="text"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Paste its link"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
        )}
        <label>
          Name
          <input
            type="text"
            maxLength={80}
            placeholder="The issue's title, unless you type one"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <button type="submit" className="button primary" disabled={busy || !ref}>
          {busy ? "Reading the issue…" : "Create channel"}
        </button>
      </form>
    </div>
  );
}
