/** Listens for the hub's signal on Sockudo, which speaks Pusher's protocol. */
import type { WritableAtom } from "nanostores";
import Pusher from "pusher-js";
import type { MeView } from "../shared/types.ts";
import { call } from "./api.ts";

export interface Live {
  /**
   * Subscribes again if the last try failed. A connection that opens during a deploy finds nobody
   * to sign its subscription, and the client library doesn't try again by itself.
   */
  heal(): void;
  stop(): void;
}

export function startLive(
  settings: NonNullable<MeView["sockudo"]>,
  options: { onNews: () => void; $live: WritableAtom<"off" | "connecting" | "on"> },
): Live {
  const { $live, onNews } = options;
  const url = new URL(settings.url);
  const secure = url.protocol === "https:";
  const port = Number(url.port) || (secure ? 443 : 80);
  const pusher = new Pusher(settings.key, {
    // Not used with a host of its own, but the library insists on one.
    cluster: "hub",
    wsHost: url.hostname,
    wsPort: port,
    wssPort: port,
    wsPath: url.pathname.replace(/\/$/, ""),
    forceTLS: secure,
    enabledTransports: ["ws", "wss"],
    channelAuthorization: {
      transport: "ajax",
      endpoint: "/api/sockudo/auth",
      customHandler: ({ socketId, channelName }, done) => {
        call<{ auth: string }>("POST", "/sockudo/auth", { socketId, channel: channelName }).then(
          (answer) => done(null, answer),
          (error: unknown) => done(error instanceof Error ? error : new Error(String(error)), null),
        );
      },
    },
  });

  let failed = false;
  let subscribedBefore = false;
  $live.set("connecting");

  const subscribe = () => {
    const channel = pusher.subscribe(settings.channel);
    channel.unbind_all();
    channel.bind("changed", onNews);
    channel.bind("pusher:subscription_succeeded", () => {
      failed = false;
      $live.set("on");
      // Signals sent while the line was down are gone, so ask once.
      if (subscribedBefore) onNews();
      subscribedBefore = true;
    });
    channel.bind("pusher:subscription_error", () => {
      failed = true;
      $live.set("off");
    });
  };
  subscribe();
  pusher.connection.bind("state_change", ({ current }: { current: string }) => {
    if (current === "connected") return;
    $live.set(current === "connecting" ? "connecting" : "off");
  });

  return {
    heal() {
      if (!failed || pusher.connection.state !== "connected") return;
      failed = false;
      pusher.unsubscribe(settings.channel);
      subscribe();
    },
    stop() {
      pusher.disconnect();
      $live.set("off");
    },
  };
}
