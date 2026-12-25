import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ThreadView } from "../../shared/types.ts";
import { send } from "../hub.ts";
import { LockIcon } from "./icons.tsx";

const draftKey = (channelId: string) => `hub-draft:${channelId}`;

function loadDraft(channelId: string): string {
  try {
    return localStorage.getItem(draftKey(channelId)) ?? "";
  } catch {
    return "";
  }
}

function saveDraft(channelId: string, text: string): void {
  try {
    if (text === "") localStorage.removeItem(draftKey(channelId));
    else localStorage.setItem(draftKey(channelId), text);
  } catch {
    // Private windows can refuse to store. The text is still in the box.
  }
}

export function Composer(props: {
  channelId: string;
  thread: ThreadView;
  quickReplies: string[];
  onSent: () => void;
}) {
  const { channelId, thread, quickReplies, onSent } = props;
  const [text, setText] = useState(() => loadDraft(channelId));
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => saveDraft(channelId, text), [channelId, text]);

  // The box grows with its text, up to the limit in the style sheet.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [text]);

  const submit = () => {
    const body = text.trim();
    if (body === "") return;
    setText("");
    send(channelId, body);
    onSent();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };
  /** A quick reply only fills the box, so there is room to add to it. */
  const fill = (reply: string) => {
    setText(text.trim() === "" ? `${reply} ` : `${text.trimEnd()}\n${reply} `);
    box.current?.focus();
  };

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {quickReplies.length > 0 && (
        <div className="quick" role="group" aria-label="Quick replies">
          {quickReplies.map((reply) => (
            <button key={reply} type="button" className="chip" onClick={() => fill(reply)}>
              {reply}
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label="Message"
        placeholder="Write a message"
      />
      <div className="composer-foot">
        <span className="where">
          {thread.private ? (
            <>
              <LockIcon /> Posts to the private {thread.repo}#{thread.number}
            </>
          ) : (
            <>
              Posts publicly on {thread.repo}#{thread.number}
            </>
          )}
        </span>
        <button type="submit" className="button primary" disabled={text.trim() === ""}>
          Send
        </button>
      </div>
    </form>
  );
}
