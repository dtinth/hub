/**
 * The part of the Pusher protocol that the hub uses, checked as strictly as Sockudo would: a private
 * channel needs a signed subscription, and an event needs a signed request.
 */
import { createHash, createHmac, randomInt } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type WebSocket, WebSocketServer } from "ws";

export class FakeSockudo {
  readonly key = "hub-key";
  readonly secret = "sockudo-app-secret";
  readonly appId = "hub";
  /** What reached a subscriber or was refused, for tests to look at. */
  readonly log: string[] = [];
  url = "";
  readonly #server: Server;
  readonly #sockets = new Map<WebSocket, Set<string>>();

  constructor() {
    this.#server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const [status, body] = this.#event(
          request.method ?? "",
          new URL(request.url ?? "/", "http://fake"),
          Buffer.concat(chunks).toString("utf8"),
        );
        response.writeHead(status, { "content-type": "application/json" }).end(body);
      });
    });
    const sockets = new WebSocketServer({ server: this.#server });
    sockets.on("connection", (socket) => this.#connect(socket));
  }

  async listen(port = 0): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(port, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }

  /** Drops every line, as a restart does. */
  hangUp(): void {
    for (const socket of this.#sockets.keys()) socket.terminate();
  }

  close(): void {
    this.hangUp();
    this.#server.close();
  }

  subscribers(channel: string): number {
    return [...this.#sockets.values()].filter((channels) => channels.has(channel)).length;
  }

  #sign = (value: string) => createHmac("sha256", this.secret).update(value).digest("hex");

  #event(method: string, url: URL, body: string): [number, string] {
    const query = [...url.searchParams]
      .filter(([name]) => name !== "auth_signature")
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => `${name}=${value}`)
      .join("&");
    const fresh =
      Math.abs(Date.now() / 1000 - Number(url.searchParams.get("auth_timestamp"))) < 600;
    const md5 = createHash("md5").update(body).digest("hex");
    if (
      method !== "POST" ||
      url.pathname !== `/apps/${this.appId}/events` ||
      url.searchParams.get("auth_key") !== this.key ||
      url.searchParams.get("body_md5") !== md5 ||
      url.searchParams.get("auth_signature") !== this.#sign(`POST\n${url.pathname}\n${query}`) ||
      !fresh
    ) {
      this.log.push("refused an event");
      return [401, '{"error":"unauthorized"}'];
    }
    const event = JSON.parse(body) as { name: string; channels: string[]; data: string };
    for (const channel of event.channels) {
      this.log.push(`${event.name} on ${channel}: ${event.data}`);
      for (const [socket, channels] of this.#sockets) {
        if (channels.has(channel)) {
          socket.send(JSON.stringify({ event: event.name, channel, data: event.data }));
        }
      }
    }
    return [200, "{}"];
  }

  #connect(socket: WebSocket): void {
    const socketId = `${randomInt(1e6)}.${randomInt(1e6)}`;
    const channels = new Set<string>();
    this.#sockets.set(socket, channels);
    const send = (event: string, data: unknown, channel?: string) =>
      socket.send(JSON.stringify({ event, data: JSON.stringify(data), channel }));
    send("pusher:connection_established", { socket_id: socketId, activity_timeout: 120 });
    socket.on("close", () => this.#sockets.delete(socket));
    socket.on("message", (raw: Buffer) => {
      const message = JSON.parse(raw.toString("utf8")) as {
        event: string;
        data: { channel?: string; auth?: string };
      };
      const channel = message.data.channel ?? "";
      if (message.event === "pusher:ping") send("pusher:pong", {});
      if (message.event === "pusher:unsubscribe") channels.delete(channel);
      if (message.event === "pusher:subscribe") {
        if (message.data.auth !== `${this.key}:${this.#sign(`${socketId}:${channel}`)}`) {
          this.log.push(`refused a subscription to ${channel}`);
          send("pusher:subscription_error", { type: "AuthError", status: 401 }, channel);
          return;
        }
        channels.add(channel);
        send("pusher_internal:subscription_succeeded", {}, channel);
      }
    });
  }
}
