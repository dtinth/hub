import { useStore } from "@nanostores/react";
import { useEffect } from "react";
import { ChannelPane } from "./components/ChannelPane.tsx";
import { NewChannel } from "./components/NewChannel.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { SignIn } from "./components/SignIn.tsx";
import { $me, $reachable, $state, start } from "./hub.ts";
import { $route, followHistory, openPath } from "./route.ts";

export function App() {
  const me = useStore($me);
  const route = useStore($route);
  const state = useStore($state);
  const reachable = useStore($reachable);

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

  if (me === "signed_out") return <SignIn />;
  if (me === "unknown") {
    return (
      <main className="blank" aria-busy="true">
        {!reachable && <p>The hub isn't answering. Trying again…</p>}
      </main>
    );
  }
  return (
    <div className="shell" data-screen={route.screen}>
      <Sidebar me={me} />
      <main className="stage">
        {route.screen === "channel" && <ChannelPane key={route.id} id={route.id} />}
        {route.screen === "thread" && <NewChannel thread={route.ref} />}
        {(route.screen === "new" || route.screen === "list") && <NewChannel />}
      </main>
    </div>
  );
}
