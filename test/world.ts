/** A whole hub around a fake GitHub, with a clock that only the test moves. */
import type { PairingOffer } from "../src/shared/sessions.ts";
import { FakeGitHub, type FakeEvent, signEvent } from "../dev/fakeGitHub.ts";
import { FakeClaw } from "../dev/fakeClaw.ts";
import { FakeBridge } from "../dev/fakeBridge.ts";
import { createClaw } from "../src/server/claw.ts";
import { createApp } from "../src/server/app.ts";
import { type Config, loadConfig } from "../src/server/config.ts";
import { Courier } from "../src/server/courier.ts";
import { type Db, openDb } from "../src/server/db.ts";
import { createDevNull } from "../src/server/devnull.ts";
import { Line } from "../src/server/line.ts";
import { createGitHubApi } from "../src/server/github.ts";
import { Secret } from "../src/server/secret.ts";
import { sealSession } from "../src/server/session.ts";
import { Store } from "../src/server/store.ts";
import type { BoxAnswer, BoxReport, Call } from "../src/shared/calls.ts";
import type { AgentView, BoxView, ChannelView, StateView } from "../src/shared/types.ts";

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
  DEVNULL_BRIDGE_URL: "https://bridge.test",
  DEVNULL_BRIDGE_TOKEN: "dnb_token",
  DEVNULL_BRIDGE_SECRET: "d".repeat(32),
});

export const CLOUD_SESSION = "session_01Aa2Bb3Cc4Dd5Ee6Ff7Gg8";

export interface ToolAnswer {
  text: string;
  isError: boolean;
}

export class World {
  now = Date.parse("2026-12-25T06:00:00Z");
  readonly github = new FakeGitHub({ now: () => this.now });
  readonly db: Db = openDb(":memory:");
  readonly logs: string[] = [];
  signals = 0;
  /** How often the boxes were told that a call waits. */
  boxSignals = 0;
  #key: string | null = null;
  store!: Store;
  readonly claw = new FakeClaw(this.github, { secret: EVENT_SECRET, now: () => this.now });
  readonly bridge = new FakeBridge({
    token: "dnb_token",
    secret: "d".repeat(32),
    now: () => this.now,
  });
  /** Whether the hub is told where claw is. */
  knowsClaw = false;
  /** Whether the hub is told where the dev-null.sh bridge is. */
  knowsBridge = false;
  courier!: Courier;
  line = new Line();
  /** How long the hub holds a session's question open. */
  holdMs = 0;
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
      calling: () => {
        this.boxSignals += 1;
      },
    };
    this.line.close();
    const line = new Line();
    this.line = line;
    const log = (message: string) => void this.logs.push(message);
    const github = createGitHubApi(testConfig, { fetch: this.github.fetch });
    this.store = new Store(this.db, {
      me: "dtinth",
      now: () => this.now,
      onCall: () => {
        line.ring();
        signal.calling();
      },
    });
    this.store.recoverAfterRestart();
    const config = this.knowsBridge ? testConfig : { ...testConfig, devNull: null };
    const devNull =
      config.devNull &&
      createDevNull({ ...config, ...config.devNull }, { fetch: this.bridge.fetch });
    this.courier = new Courier({
      store: this.store,
      github,
      signal,
      claw: this.knowsClaw
        ? createClaw({ ...testConfig, clawUrl: "https://claw.test" }, { fetch: this.claw.fetch })
        : null,
      devNull,
      log,
      now: () => this.now,
      wait: async () => this.whileWaiting(),
    });
    this.app = createApp({
      config,
      store: this.store,
      github,
      signal,
      courier: this.courier,
      devNull,
      line,
      holdMs: this.holdMs,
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

  /** Hands over what the bridge has forwarded since the last call. Returns what changed. */
  async forwardAll(): Promise<string[]> {
    const changes: string[] = [];
    for (const event of this.bridge.events.splice(0)) {
      const response = await this.app.request("/events/dev-null", {
        method: "POST",
        headers: { "x-hub-signature-256": event.signature },
        body: event.body,
      });
      const answer = (await response.json()) as { change?: string };
      changes.push(answer.change ?? String(response.status));
    }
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

  /** Makes a key for the connector, as the page does. */
  async connectorKey(): Promise<string> {
    const answer = await this.call("POST", "/keys", { name: crypto.randomUUID() });
    return ((await answer.json()) as { key: string }).key;
  }

  /** Adds a box, as the page does. */
  async addBox(name: string): Promise<string> {
    const body = JSON.stringify({ kind: "box", box: "homelab" });
    const asked = await this.app.request("/session/ask", { method: "POST", body });
    const { code, token } = (await asked.json()) as PairingOffer;
    await this.call("POST", `/pairings/${code}`, { name });
    return token;
  }

  async askAsBox(key: string, report: unknown, headers = {}): Promise<Response> {
    return this.app.request("/box/calls", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, ...headers },
      body: JSON.stringify(report),
    });
  }

  /** Asks for calls, as the program on a box does. */
  async takeCalls(key: string, report: Partial<BoxReport> = {}): Promise<Call[]> {
    const whole = { host: "homelab", cloud: true, signedIn: true, signInEndsAt: null, done: [] };
    const answer = await this.askAsBox(key, { ...whole, wantsCalls: true, ...report });
    return ((await answer.json()) as BoxAnswer).calls;
  }

  async box(name: string): Promise<BoxView | undefined> {
    return (await this.state()).boxes.find((box) => box.name === name);
  }

  async mcp(message: unknown, key: string | null, headers = {}): Promise<Response> {
    return this.app.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key === null ? {} : { authorization: `Bearer ${key}` }),
        ...headers,
      },
      body: JSON.stringify(message),
    });
  }

  /** Uses one of the connector's tools, as a session does. */
  async tool(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
    this.#key ??= await this.connectorKey();
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
    const answer = (await (await this.mcp(call, this.#key)).json()) as {
      result: { content: { text: string }[]; isError: boolean };
    };
    return { text: answer.result.content[0]!.text, isError: answer.result.isError };
  }

  async pair(agent: string, session = CLOUD_SESSION): Promise<ToolAnswer> {
    return this.tool("pair", { agent, place: "cloud", session });
  }

  async agent(name: string): Promise<AgentView | undefined> {
    return (await this.state()).agents.find((agent) => agent.name === name);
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
