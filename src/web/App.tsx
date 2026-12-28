import { useStore } from "@nanostores/react";
import { ChannelPane } from "./components/ChannelPane.tsx";
import { Connections } from "./components/Connections.tsx";
import { NewChannel } from "./components/NewChannel.tsx";
import { Pair } from "./components/Pair.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { SignIn } from "./components/SignIn.tsx";
import { useHub } from "./hooks/useHub.ts";
import { $me, $reachable } from "./hub.ts";
import { $route } from "./route.ts";

export function App() {
  const me = useStore($me);
  const route = useStore($route);
  const reachable = useStore($reachable);

  useHub();

  if (me === "signed_out") return <SignIn />;
  if (me === "unknown") {
    return (
      <main className="blank" aria-busy="true">
        {!reachable && <p>The hub isn't answering. Trying again…</p>}
      </main>
    );
  }
  return (
    <main className="shell" data-screen={route.screen}>
      <Sidebar me={me} />
      <div className="stage">
        {route.screen === "channel" && <ChannelPane key={route.id} id={route.id} />}
        {route.screen === "thread" && <NewChannel thread={route.ref} />}
        {route.screen === "connections" && <Connections />}
        {route.screen === "pair" && <Pair key={route.code} code={route.code} />}
        {(route.screen === "new" || route.screen === "list") && <NewChannel />}
      </div>
    </main>
  );
}
