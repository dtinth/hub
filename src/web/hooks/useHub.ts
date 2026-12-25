import { useStore } from "@nanostores/react";
import { useEffect } from "react";
import { $state, start } from "../hub.ts";
import { $route, followHistory, openPath } from "../route.ts";

/** Runs everything that the page needs for as long as it is open. */
export function useHub(): void {
  const route = useStore($route);
  const state = useStore($state);

  useEffect(start, []);
  useEffect(followHistory, []);

  // An address copied from GitHub opens the channel that has that issue already.
  useEffect(() => {
    if (route.screen !== "thread" || !state) return;
    const channel = state.channels.find(
      ({ thread }) =>
        thread.repo.toLowerCase() === route.ref.repo.toLowerCase() &&
        thread.number === route.ref.number,
    );
    if (channel) openPath(`/c/${channel.id}`, true);
  }, [route, state]);

  const waiting = state?.channels.filter((channel) => channel.turn === "me").length ?? 0;
  useEffect(() => {
    document.title = waiting > 0 ? `(${waiting}) hub` : "hub";
  }, [waiting]);
}
