import type { MessageView, OutboxView, ThreadView } from "../../shared/types.ts";
import { useAction } from "../hooks/useAction.ts";
import { useCopy } from "../hooks/useCopy.ts";
import { useNow } from "../hooks/useNow.ts";
import { discardOutbox, dropUnsaved, retryOutbox, retryUnsaved, type Unsaved } from "../hub.ts";
import { clock, fullTime } from "../time.ts";
import { Markdown } from "./Markdown.tsx";

/** Whose `#12` a comment means. dev-null.sh has no such thing, and shows its text as it is. */
const repoOf = (thread: ThreadView) => (thread.source === "github" ? thread.repo : null);

export function Message({ message, thread }: { message: MessageView; thread: ThreadView }) {
  const now = useNow();
  const { copied, copy } = useCopy();
  return (
    <article className="message" data-from={message.authorKind}>
      <header>
        <strong>{message.author}</strong>
        <a href={message.url} target="_blank" rel="noopener noreferrer">
          <time
            dateTime={new Date(message.createdAt).toISOString()}
            title={fullTime(message.createdAt)}
          >
            {clock(message.createdAt, now)}
          </time>
        </a>
        {message.editedBy !== null ? (
          <span className="edited by-other">edited by {message.editedBy}</span>
        ) : (
          message.edited && <span className="edited">edited</span>
        )}
        {!message.deleted && message.body !== "" && (
          <button type="button" className="plain copy" onClick={() => copy(message.body)}>
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </header>
      {message.deleted ? (
        <p className="gone">Deleted on GitHub</p>
      ) : (
        <>
          {message.body.trim() !== "" ? (
            <Markdown text={message.body} repo={repoOf(thread)} author={message.authorKind} />
          ) : (
            message.images.length === 0 && <p className="gone">No text</p>
          )}
          <Pictures message={message} />
        </>
      )}
    </article>
  );
}

/** A stranger's pictures don't load by themselves, or the stranger could see when this page is open. */
function Pictures({ message }: { message: MessageView }) {
  if (message.images.length === 0) return null;
  return (
    <div className="pictures">
      {message.images.map((url, index) => (
        <a key={url} href={url} target="_blank" rel="noopener noreferrer">
          {message.authorKind === "other" ? (
            `Picture ${index + 1}`
          ) : (
            <img src={url} alt={`Attachment ${index + 1}`} loading="lazy" />
          )}
        </a>
      ))}
    </div>
  );
}

/** A message that isn't on its site yet, whether this device or the hub is holding it. */
export function Pending(props: { message: OutboxView | Unsaved; thread: ThreadView }) {
  const { message, thread } = props;
  const { busy, problem, run } = useAction();
  const inHub = "state" in message;
  const from = inHub ? message.senderKind : "me";
  // The hub goes on trying an agent's answer by itself, so only a refusal needs this person.
  const stuck = inHub
    ? message.state === "failed" || (message.state === "unsure" && from === "me")
    : message.error !== null;
  const status = inHub
    ? {
        queued: "Waiting",
        sending: "Sending",
        unsure: from === "me" ? "Not sure it arrived" : "Trying again",
        failed: "Not sent",
      }[message.state]
    : stuck
      ? "Not sent"
      : "Waiting for the hub";
  const retry = () =>
    run(inHub ? () => retryOutbox(message.id) : async () => retryUnsaved(message.id));
  const discard = () =>
    run(inHub ? () => discardOutbox(message.id) : async () => dropUnsaved(message.id));
  return (
    <article className="message pending" data-from={from} data-stuck={stuck || undefined}>
      <header>
        <strong>{inHub ? message.sender : "You"}</strong>
        <span className="status">{status}</span>
      </header>
      <Markdown text={message.body} repo={repoOf(thread)} author={from} />
      {!stuck && message.error !== null && <p className="hint">{message.error}</p>}
      {stuck && (
        <footer>
          <p role="alert">{problem ?? message.error}</p>
          <button type="button" className="button small" onClick={retry} disabled={busy}>
            {inHub && message.state === "unsure" ? "Check, then send again" : "Send again"}
          </button>
          <button type="button" className="button small quiet" onClick={discard} disabled={busy}>
            Discard
          </button>
        </footer>
      )}
    </article>
  );
}
