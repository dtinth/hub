/** A whole hub around a fake GitHub, with a clock that only the test moves. */
import { FakeGitHub, type FakeEvent, signEvent } from "../dev/fakeGitHub.ts";
import { createApp } from "../src/server/app.ts";
import { type Config, loadConfig } from "../src/server/config.ts";
import { Courier } from "../src/server/courier.ts";
import { type Db, openDb } from "../src/server/db.ts";
import { createGitHubApi } from "../src/server/github.ts";
import { Secret } from "../src/server/secret.ts";
import { sealSession } from "../src/server/session.ts";
import { Store } from "../src/server/store.ts";
import type { ChannelView, StateView } from "../src/shared/types.ts";

export const EVENT_SECRET = "e".repeat(32);

export const testConfig: Config = loadConfig({
  BASE_URL: "https://hub.test",
  SESSION_SECRET: "s".repeat(32),
  EVENT_SECRET,
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "client-secret",
  SOCKUDO_URL: "https://sockudo.test",
  SOCKUDO_APP_ID: "hub",
  SOCKUDO_APP_KEY: "hub-key",
  SOCKUDO_APP_SECRET: "hub-secret",
});

export class World {
  now = Date.parse("2026-12-25T06:00:00Z");
  readonly github = new FakeGitHub({ now: () => this.now });
  readonly db: Db = openDb(":memory:");
  readonly logs: string[] = [];
  signals = 0;
  store!: Store;
  courier!: Courier;
  app!: ReturnType<typeof createApp>;
  /** What the hub does while it waits before it looks at the issue again. */
  whileWaiting: () => void = () => {};

  constructor() {
    this.start();
  }

  /** Starts the hub, or starts it again on the same file. */
  start(): void {
    const signal = {
      changed: () => {
        this.signals += 1;
      },
    };
    const log = (message: string) => void this.logs.push(message);
    const github = createGitHubApi(testConfig, { fetch: this.github.fetch });
    this.store = new Store(this.db, { me: "dtinth", now: () => this.now });
    this.store.recoverAfterRestart();
    this.courier = new Courier({
      store: this.store,
      github,
      signal,
      log,
      now: () => this.now,
      wait: async () => this.whileWaiting(),
    });
    this.app = createApp({
      config: testConfig,
      store: this.store,
      github,
      signal,
      courier: this.courier,
      log,
    });
  }

  tick(seconds = 60): void {
    this.now += seconds * 1000;
  }

  /** Hands an event to the hub, as claw does. Returns what changed. */
  async deliver(event: FakeEvent, secret = EVENT_SECRET): Promise<string> {
    const response = await this.app.request("/events/github", {
      method: "POST",
      headers: {
        "x-github-event": event.name,
        "x-hub-signature-256": signEvent(secret, event.body),
      },
      body: event.body,
    });
    const answer = (await response.json()) as { change?: string };
    return answer.change ?? String(response.status);
  }

  /** Hands over every event that GitHub has sent since the last call. */
  async deliverAll(): Promise<string[]> {
    const changes: string[] = [];
    for (const event of this.github.events.splice(0)) changes.push(await this.deliver(event));
    return changes;
  }

  async cookie(login = "dtinth"): Promise<string> {
    const value = await sealSession(
      { login, token: new Secret("gho_fake") },
      testConfig.sessionSecret,
    );
    return `__Host-hub_session=${value}`;
  }

  async call(method: string, path: string, body?: unknown): Promise<Response> {
    return this.app.request(`/api${path}`, {
      method,
      headers: { cookie: await this.cookie(), "x-hub": "1", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async bind(link: string, name?: string): Promise<string> {
    const response = await this.call("POST", "/channels", { link, name });
    return ((await response.json()) as { id: string }).id;
  }

  async channel(id: string): Promise<ChannelView> {
    return (await (await this.call("GET", `/channels/${id}`)).json()) as ChannelView;
  }

  async state(): Promise<StateView> {
    return (await (await this.call("GET", "/state")).json()) as StateView;
  }

  /** Lets the work that an answer left behind finish. */
  async settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  }

  async send(channel: string, body: string, id: string = crypto.randomUUID()): Promise<string> {
    await this.call("POST", `/channels/${channel}/messages`, { id, body });
    await this.settle();
    return id;
  }
}
