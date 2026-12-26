import { useEffect } from "react";
import type { ChannelView } from "../../shared/types.ts";
import { markRead } from "../hub.ts";

/** Marks an open channel as read, but only while somebody can see it. */
export function useMarkRead(view: ChannelView): void {
  const { id } = view.channel;
  const { readUpTo } = view;
  const newest = view.messages.reduce((highest, message) => Math.max(highest, message.id), 0);
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === "visible" && newest > readUpTo) void markRead(id, newest);
    };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [id, newest, readUpTo]);
}
