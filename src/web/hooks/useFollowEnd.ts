import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** Within this many pixels of the end, new messages keep the end in view. */
const NEAR_END = 120;

const isNearEnd = (element: HTMLElement | null) =>
  element === null || element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;

/**
 * Scrolls a conversation: it starts at the first new message, or at the end, and stays at the end
 * as messages arrive unless the reader has scrolled away.
 */
export function useFollowEnd(count: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const firstNew = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const lastTop = useRef(0);

  const toEnd = useCallback((behavior: ScrollBehavior) => {
    const element = scroller.current;
    element?.scrollTo({ top: element.scrollHeight, behavior });
  }, []);

  useLayoutEffect(() => {
    if (firstNew.current) firstNew.current.scrollIntoView({ block: "start" });
    else toEnd("instant");
    setAtEnd(isNearEnd(scroller.current));
  }, [toEnd]);

  const shown = useRef(count);
  useLayoutEffect(() => {
    if (count > shown.current && atEnd) toEnd("smooth");
    shown.current = count;
  }, [count, atEnd, toEnd]);

  // Pictures and fonts arrive late and push the end away.
  useEffect(() => {
    const element = scroller.current;
    const content = element?.firstElementChild;
    if (!element || !content || !atEnd) return undefined;
    const observer = new ResizeObserver(() => toEnd("instant"));
    observer.observe(content);
    observer.observe(element);
    return () => observer.disconnect();
  }, [atEnd, toEnd]);

  const onScroll = useCallback(() => {
    const top = scroller.current?.scrollTop ?? 0;
    // On the way down, a smooth scroll to the end is not there yet. Only going up means "stop".
    if (isNearEnd(scroller.current)) setAtEnd(true);
    else if (top < lastTop.current) setAtEnd(false);
    lastTop.current = top;
  }, []);

  return { scroller, firstNew, atEnd, onScroll, toEnd, stayAtEnd: () => setAtEnd(true) };
}
