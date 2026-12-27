/**
 * Hears the hub's signal that a call waits, through Sockudo and Pusher's protocol.
 *
 * It may fail in any way it likes, because the box asks the hub every minute anyway. `keep` runs
 * with each of those questions and mends the line if it is down.
 */
import type { BoxAnswer } from "../shared/calls.ts";

export interface Listener {
  keep(settings: BoxAnswer["sockudo"]): void;
  stop(): void;
}

export function createListener(options: {
  authorize: (socketId: string) => Promise<string>;
  onSignal: () => void;
}): Listener {
  let socket: WebSocket | null = null;
  /** Cleared when a ping goes out, set by whatever comes back. */
  let heard = false;

  function connect(settings: NonNullable<BoxAnswer["sockudo"]>): WebSocket {
    const url = new URL(settings.url);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `${url.pathname.replace(/\/$/, "")}/app/${encodeURIComponent(settings.key)}`;
    url.search = "?protocol=7&client=hub-box&version=1";
    const line = new WebSocket(url);
    const send = (event: string, data: unknown) => line.send(JSON.stringify({ event, data }));
    const fail = () => line.close();
    line.addEventListener("message", ({ data }) => {
      heard = true;
      const message = read(data);
      if (message?.["event"] === "pusher:ping") send("pusher:pong", {});
      if (message?.["event"] === "pusher:connection_established") {
        const socketId = String(read(message["data"])?.["socket_id"]);
        options.authorize(socketId).then((auth) => {
          send("pusher:subscribe", { channel: settings.channel, auth });
        }, fail);
      }
      // A call may have come in while nobody listened.
      if (message?.["event"] === "pusher_internal:subscription_succeeded") options.onSignal();
      if (message?.["event"] === "pusher:subscription_error") fail();
      if (message?.["event"] === "changed") options.onSignal();
    });
    // Without a listener, a failed line would end the program.
    line.addEventListener("error", () => {});
    return line;
  }

  return {
    keep(settings) {
      const dead = socket === null || socket.readyState > WebSocket.OPEN || !heard;
      if (dead) socket?.close();
      if (settings === null) {
        socket?.close();
        socket = null;
        return;
      }
      if (dead) {
        socket = connect(settings);
        // A new line gets until the next question to say something.
        heard = true;
      } else if (socket?.readyState === WebSocket.OPEN) {
        heard = false;
        socket.send(JSON.stringify({ event: "pusher:ping", data: {} }));
      }
    },
    stop() {
      socket?.close();
      socket = null;
    },
  };
}

function read(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : null;
  } catch {
    return null;
  }
}
