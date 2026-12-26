/**
 * The live signal, through Sockudo and its Pusher-compatible API.
 *
 * A signal says only "something new", never what. Whoever hears it asks the hub, so a lost signal
 * costs a minute at most and Sockudo never sees a message.
 */
import { createHash, createHmac } from "node:crypto";
import type { SockudoConfig } from "./config.ts";
import type { Secret } from "./secret.ts";

/** The page listens here. Each box gets a channel of its own later. */
export const PAGE_CHANNEL = "private-hub";
const EVENT = "changed";

const sign = (secret: Secret, value: string) =>
  createHmac("sha256", secret.reveal()).update(value).digest("hex");

/** Proves to Sockudo that the hub lets this connection listen to a private channel. */
export function signSubscription(config: SockudoConfig, socketId: string, channel: string): string {
  return `${config.key}:${sign(config.secret, `${socketId}:${channel}`)}`;
}

/** The query of a signed request to `POST /apps/:id/events`. */
export function signTrigger(config: SockudoConfig, body: string, timestamp: number): string {
  const query = [
    `auth_key=${config.key}`,
    `auth_timestamp=${timestamp}`,
    "auth_version=1.0",
    `body_md5=${createHash("md5").update(body).digest("hex")}`,
  ].join("&");
  const path = `/apps/${config.appId}/events`;
  return `${query}&auth_signature=${sign(config.secret, `POST\n${path}\n${query}`)}`;
}

export interface Signal {
  /** Says that something changed. Several calls close together become one signal. */
  changed(): void;
}

export const noSignal: Signal = { changed() {} };

export function createSignal(
  config: SockudoConfig,
  options: { fetch?: typeof fetch; delayMs?: number; log?: (message: string) => void } = {},
): Signal {
  const send = options.fetch ?? fetch;
  const log = options.log ?? ((message) => console.warn(message));
  const delayMs = options.delayMs ?? 50;
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function trigger(): Promise<void> {
    const body = JSON.stringify({ name: EVENT, channels: [PAGE_CHANNEL], data: "{}" });
    const query = signTrigger(config, body, Math.floor(Date.now() / 1000));
    try {
      const response = await send(`${config.apiUrl}/apps/${config.appId}/events?${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(5000),
      });
      const answer = await response.text();
      if (!response.ok)
        log(`Sockudo refused a signal (${response.status}): ${answer.slice(0, 200)}`);
    } catch (error) {
      log(`Sockudo can't be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    changed() {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void trigger();
      }, delayMs);
    },
  };
}
