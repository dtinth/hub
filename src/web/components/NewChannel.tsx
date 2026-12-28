import { type FormEvent, useState } from "react";
import { useStore } from "@nanostores/react";
import { parseThreadRef, threadLabel, type ThreadRef } from "../../shared/threads.ts";
import { $me, createChannel } from "../hub.ts";
import { PageLink } from "./Sidebar.tsx";
import { BackIcon } from "./icons.tsx";
import { useAction } from "../hooks/useAction.ts";

export function NewChannel({ thread }: { thread?: ThreadRef }) {
  const [typed, setTyped] = useState("");
  const [name, setName] = useState("");
  const { busy, problem, run } = useAction();
  const me = useStore($me);
  const devNull = typeof me !== "string" && me.devNull;
  const link = !thread ? typed : thread.source === "github" ? threadLabel(thread) : thread.root;
  const ref = parseThreadRef(link);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(() => createChannel(link, name));
  };
  return (
    <div className="form-pane">
      <PageLink to="/" className="back">
        <BackIcon /> Channels
      </PageLink>
      <form onSubmit={submit}>
        <h1>{thread ? "Make this a channel?" : "New channel"}</h1>
        {thread ? (
          <p className="hint">{threadLabel(thread)} doesn't have a channel yet.</p>
        ) : (
          <label>
            GitHub issue or pull request{devNull && ", or a commit on dev-null.sh"}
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
            placeholder="Its title, unless you type one"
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
          {busy ? "Reading it…" : "Create channel"}
        </button>
      </form>
    </div>
  );
}
