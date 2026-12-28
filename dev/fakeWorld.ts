/**
 * The built hub in a process of its own, with stand-ins for GitHub, claw and Sockudo around it. The
 * browser tests use it, and `pnpm dev:fake` opens it for a look around.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { Secret } from "../src/server/secret.ts";
import { sealSession } from "../src/server/session.ts";
import { type FakeEvent, FakeGitHub, type FakeIssue, signEvent } from "./fakeGitHub.ts";
import { FakeBridge, type FakeCommit, type ForwardedCommit } from "./fakeBridge.ts";
import { FakeClaw } from "./fakeClaw.ts";
import { FakeSockudo } from "./fakeSockudo.ts";

const BOT = "dtinth-claw[bot]";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const listen = (fetch: (request: Request) => Response | Promise<Response>, port: number) =>
  new Promise<{ server: ServerType; port: number }>((resolve) => {
    const server = serve({ fetch, port, hostname: "127.0.0.1" }, (info: AddressInfo) =>
      resolve({ server, port: info.port }),
    );
  });

const EVENT_SECRET = "event-secret-".padEnd(32, "e");
const BRIDGE_SECRET = "bridge-secret-".padEnd(32, "b");
const BRIDGE_TOKEN = "dnb_stand-in-token";
const SESSION_SECRET = "session-secret-".padEnd(32, "s");

export class FakeWorld {
  readonly github = new FakeGitHub();
  readonly sockudo = new FakeSockudo();
  readonly claw = new FakeClaw(this.github, { secret: EVENT_SECRET });
  readonly bridge = new FakeBridge({ token: BRIDGE_TOKEN, secret: BRIDGE_SECRET });
  readonly #folder = mkdtempSync(join(tmpdir(), "hub-"));
  url = "";
  /** Everything the hub has printed. */
  output = "";
  /** Keys that a test made, which must not turn up anywhere either. */
  readonly keys: string[] = [];
  connectorKey = "";
  #hub: ChildProcess | null = null;
  readonly #servers: ServerType[] = [];
  #environment: Record<string, string> = {};

  async start(port = 0): Promise<this> {
    await this.sockudo.listen();
    const gitHub = await listen(this.github.app.fetch, 0);
    const claw = await listen(this.claw.app.fetch, 0);
    const bridge = await listen(this.bridge.app.fetch, 0);
    this.#servers.push(gitHub.server, claw.server, bridge.server);
    // The hub's own address has to be known before it starts, so find a free one first.
    const probe = await listen(() => new Response(""), port);
    await new Promise((resolve) => probe.server.close(resolve));
    this.url = `http://localhost:${probe.port}`;
    const gitHubUrl = `http://localhost:${gitHub.port}`;
    this.#environment = {
      BASE_URL: this.url,
      PORT: String(probe.port),
      DATA_DIR: this.#folder,
      SESSION_SECRET,
      EVENT_SECRET,
      CLAW_URL: `http://localhost:${claw.port}`,
      DEVNULL_BRIDGE_URL: `http://localhost:${bridge.port}`,
      DEVNULL_BRIDGE_TOKEN: BRIDGE_TOKEN,
      DEVNULL_BRIDGE_SECRET: BRIDGE_SECRET,
      GITHUB_CLIENT_ID: "client",
      GITHUB_CLIENT_SECRET: "github-client-secret",
      GITHUB_API_URL: gitHubUrl,
      GITHUB_WEB_URL: gitHubUrl,
      SOCKUDO_URL: this.sockudo.url,
      SOCKUDO_APP_ID: this.sockudo.appId,
      SOCKUDO_APP_KEY: this.sockudo.key,
      SOCKUDO_APP_SECRET: this.sockudo.secret,
    };
    this.github.onEvent = (event) => void this.#forward(event);
    this.bridge.onEvent = (event) => void this.#forwardCommit(event);
    await this.startHub();
    return this;
  }

  async startHub(): Promise<void> {
    const main = fileURLToPath(new URL("../dist/server/main.mjs", import.meta.url));
    const hub = spawn(process.execPath, [main], {
      env: { PATH: process.env["PATH"], ...this.#environment },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.#hub = hub;
    for (const stream of [hub.stdout, hub.stderr]) {
      stream.on("data", (chunk: Buffer) => (this.output += chunk.toString("utf8")));
    }
    for (let attempt = 0; attempt < 100; attempt++) {
      if (hub.exitCode !== null) throw new Error(`The hub stopped:\n${this.output}`);
      const up = await fetch(`${this.url}/healthz`).then(
        (response) => response.ok,
        () => false,
      );
      if (up) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`The hub didn't start:\n${this.output}`);
  }

  /** Stops the hub the way a deploy does. Returns its exit code. */
  async stopHub(): Promise<number | null> {
    const hub = this.#hub;
    this.#hub = null;
    if (!hub) return null;
    const exited = once(hub, "exit");
    hub.kill("SIGTERM");
    await exited;
    return hub.exitCode;
  }

  async stop(): Promise<void> {
    await this.stopHub();
    this.sockudo.close();
    for (const server of this.#servers) server.close();
  }

  /** Every secret that turned up in what the hub printed or saved. There should be none. */
  leaks(): string[] {
    const saved = readdirSync(this.#folder).map((name) =>
      readFileSync(join(this.#folder, name)).toString("latin1"),
    );
    const text = [this.output, ...saved].join("\n");
    return Object.entries({
      "GitHub token": this.github.token,
      SESSION_SECRET,
      EVENT_SECRET,
      BRIDGE_SECRET,
      BRIDGE_TOKEN,
      GITHUB_CLIENT_SECRET: "github-client-secret",
      SOCKUDO_APP_SECRET: this.sockudo.secret,
      ...Object.fromEntries(this.keys.map((key, index) => [`key ${index + 1}`, key])),
    }).flatMap(([name, value]) => (text.includes(value) ? [name] : []));
  }

  /** Signs in without a browser. Returns what asks the hub in this person's name. */
  async signIn(): Promise<(method: string, path: string, body?: unknown) => Promise<Response>> {
    const session = { login: "dtinth", token: new Secret(this.github.token) };
    const cookie = `hub_session=${await sealSession(session, new Secret(SESSION_SECRET))}`;
    return (method, path, body) =>
      fetch(`${this.url}/api${path}`, {
        method,
        headers: { cookie, "x-hub": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
  }

  /** Uses a tool of the connector, as a session does. */
  async tool(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await fetch(`${this.url}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.connectorKey}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const answer = (await response.json()) as { result: { content: { text: string }[] } };
    return answer.result.content[0]!.text;
  }

  /** What claw does with an event, with less patience between tries. */
  async #forward(event: FakeEvent): Promise<void> {
    await this.#deliver("/events/github", event.body, {
      "x-github-event": event.name,
      "x-hub-signature-256": signEvent(EVENT_SECRET, event.body),
    });
  }

  async #forwardCommit({ body, signature }: ForwardedCommit): Promise<void> {
    await this.#deliver("/events/dev-null", body, { "x-hub-signature-256": signature });
  }

  async #deliver(path: string, body: string, headers: Record<string, string>): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await fetch(this.url + path, { method: "POST", headers, body });
        if (response.ok) return;
      } catch {
        // The hub is down. Try again.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /** A thread on dev-null.sh, with an answer to it. */
  sampleThread(): FakeCommit {
    const now = Date.now();
    const root = this.bridge.say(
      null,
      "dtinth",
      "@dtinth-bot can the transit map work offline? I lose it in every tunnel",
      { at: now - 3 * HOUR },
    );
    const answer = [
      "◆ Yes, with a service worker",
      "\u3000→ the map and all stations are 340 KB",
      "\u3000→ it updates by itself when you're back online",
      "",
      "@dtinth shall I try it on a branch first? `git switch offline`",
    ].join("\n");
    this.bridge.say(root, "dtinth-bot", answer, {
      at: now - 2 * HOUR,
      postedBy: "transit",
      quiet: true,
    });
    return root;
  }

  /** A few issues that look like a real afternoon. */
  sample(): { sidebar: FakeIssue; looped: FakeIssue; stream: FakeIssue; noise: FakeIssue } {
    const { github } = this;
    const now = Date.now();
    const quiet = { quiet: true };
    const sidebar = github.addIssue({
      repo: "dtinth/claw",
      number: 12,
      title: "The sidebar shows every issue, not only mine",
      body: "Every issue that a webhook mentions ends up in the sidebar. I only want the ones where I talk with an agent.",
      createdAt: now - 26 * HOUR,
      updatedAt: now - 26 * HOUR,
    });
    github.comment(sidebar, BOT, "Looking into it. I'll start with how the list is built.", {
      at: now - 25 * HOUR,
      ...quiet,
    });
    github.comment(sidebar, "dtinth", "Thanks. Please keep the change small.", {
      at: now - 3 * HOUR,
      ...quiet,
    });
    github.comment(sidebar, "passer-by", "+1, this would help me too", {
      at: now - 2 * HOUR,
      ...quiet,
    });
    github.comment(
      sidebar,
      BOT,
      [
        "@dtinth The list is ready to look at.",
        "",
        "■ **What changed**",
        "\u3000→ Only threads where you wrote something are listed.",
        "\u3000→ The rest is folded under **Other activity**.",
        "",
        "```ts",
        "const mine = threads.filter((thread) => thread.authors.has(config.allowedLogin));",
        "```",
        "",
        "| Case | Before | After |",
        "| --- | --- | --- |",
        "| Issues listed | 41 | 6 |",
        "| Requests | 4 a minute | 1 a minute |",
        "",
        "Which order do you want? (A) newest first, or (B) your turn first. I'd take (B). See #7 for the reason.",
        "",
        "<!--",
        "Suggested quick replies:",
        "- (A)",
        "- (B)",
        "- As you recommend",
        "-->",
      ].join("\n"),
      { at: now - 12 * MINUTE, ...quiet },
    );

    const looped = github.addIssue({
      repo: "dtinth/transit.source.in.th",
      number: 31,
      title: "ชื่อสายรถไฟฟ้าแบบเต็ม",
      body: "อยากให้หน้าแรกแสดงชื่อสายแบบเต็ม เช่น **รถไฟฟ้ามหานคร สายเฉลิมรัชมงคล** แทนชื่อย่อ",
      createdAt: now - 50 * HOUR,
      updatedAt: now - 50 * HOUR,
    });
    github.comment(looped, BOT, "รับทราบ กำลังเริ่มจากรายชื่อสายทั้งหมดก่อน", {
      at: now - 9 * HOUR,
      ...quiet,
    });

    const stream = github.addIssue({
      repo: "dtinth/vxbeamer",
      number: 152,
      title: "Share the recorder as a package",
      body: "",
      login: BOT,
      pull: true,
      private: true,
      createdAt: now - 5 * HOUR,
      updatedAt: now - 5 * HOUR,
    });
    github.comment(stream, "dtinth", "Go ahead with the split.", {
      at: now - 40 * MINUTE,
      ...quiet,
    });

    const noise = github.addIssue({
      repo: "bemusic/bemuse",
      number: 844,
      title: "Update dependencies",
      login: "renovate[bot]",
      createdAt: now - 90 * HOUR,
      updatedAt: now - 90 * HOUR,
    });
    return { sidebar, looped, stream, noise };
  }
}
