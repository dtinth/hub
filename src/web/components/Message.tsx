import { memo, useMemo, useState } from "react";
import type { MessageView, OutboxView } from "../../shared/types.ts";
import { discardOutbox, dropUnsaved, retryOutbox, retryUnsaved, type Unsaved } from "../hub.ts";
import { renderMarkdown } from "../markdown.ts";
import { clock, fullTime } from "../time.ts";
import { useAction } from "./useAction.ts";
import { useNow } from "./useNow.ts";

/** Comment text. `memo` keeps pictures and selections in place while the page checks for news. */
const Body = memo(function Body(props: {
  text: string;
  repo: string;
  author: MessageView["authorKind"];
}) {
  const html = useMemo(
    () => renderMarkdown(props.text, props.repo, props.author),
    [props.text, props.repo, props.author],
  );
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
});

export function Message({ message, repo }: { message: MessageView; repo: string }) {
  const now = useNow();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(message.body).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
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
          <button type="button" className="plain copy" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </header>
      {message.deleted ? (
        <p className="gone">Deleted on GitHub</p>
      ) : message.body.trim() === "" ? (
        <p className="gone">No text</p>
      ) : (
        <Body text={message.body} repo={repo} author={message.authorKind} />
      )}
    </article>
  );
}

/** A message that isn't on GitHub yet, whether this device or the hub is holding it. */
export function Pending(props: { message: OutboxView | Unsaved; repo: string }) {
  const { message, repo } = props;
  const { busy, problem, run } = useAction();
  const inHub = "state" in message;
  const stuck = inHub
    ? message.state === "failed" || message.state === "unsure"
    : message.error !== null;
  const status = inHub
    ? { queued: "Waiting", sending: "Sending", unsure: "Not sure it arrived", failed: "Not sent" }[
        message.state
      ]
    : stuck
      ? "Not sent"
      : "Waiting for the hub";
  const retry = () =>
    run(inHub ? () => retryOutbox(message.id) : async () => retryUnsaved(message.id));
  const discard = () =>
    run(inHub ? () => discardOutbox(message.id) : async () => dropUnsaved(message.id));
  return (
    <article className="message pending" data-from="me" data-stuck={stuck || undefined}>
      <header>
        <strong>{inHub ? message.sender : "You"}</strong>
        <span className="status">{status}</span>
      </header>
      <Body text={message.body} repo={repo} author="me" />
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
