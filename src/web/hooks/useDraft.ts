import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { load, save } from "../storage.ts";

/** The text in a channel's box, which this device keeps until it is sent. */
export function useDraft(channelId: string) {
  const key = `hub-draft:${channelId}`;
  const [text, setText] = useState(() => load(key, ""));
  useEffect(() => save(key, text === "" ? null : text), [key, text]);
  return [text, setText] as const;
}

/** Gives a box to attach, and keeps it as tall as its text, up to the limit in the style sheet. */
export function useAutoGrow(text: string): RefObject<HTMLTextAreaElement | null> {
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "";
    if (text !== "") element.style.height = `${element.scrollHeight + 2}px`;
  }, [text]);
  return box;
}
