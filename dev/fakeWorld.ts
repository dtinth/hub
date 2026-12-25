/**
 * The whole hub on this computer, with stand-ins for GitHub, claw and Sockudo. The browser tests use
 * it, and `pnpm dev:fake` opens it for a look around.
 */
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { createApp } from "../src/server/app.ts";
import { type Config, loadConfig } from "../src/server/config.ts";
import { type Db, openDb } from "../src/server/db.ts";
import { createGitHubApi } from "../src/server/github.ts";
import { servePage } from "../src/server/page.ts";
import { createSignal } from "../src/server/sockudo.ts";
import { Store } from "../src/server/store.ts";
import { type FakeEvent, FakeGitHub, type FakeIssue, signEvent } from "./fakeGitHub.ts";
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

export class FakeWorld {
  readonly github = new FakeGitHub();
  readonly sockudo = new FakeSockudo();
  readonly #folder = mkdtempSync(join(tmpdir(), "hub-"));
  config!: Config;
  url = "";
  #hub: ServerType | null = null;
  #db: Db | null = null;
  #gitHubServer: ServerType | null = null;
  #port = 0;

  async start(port = 0): Promise<this> {
    await this.sockudo.listen();
    const gitHub = await listen(this.github.app.fetch as never, 0);
    this.#gitHubServer = gitHub.server;
    // The hub's own address has to be known before it starts, so find a free one first.
    const probe = await listen(() => new Response(""), port);
    this.#port = probe.port;
    await new Promise((resolve) => probe.server.close(resolve));
    this.url = `http://localhost:${this.#port}`;
    const gitHubUrl = `http://localhost:${gitHub.port}`;
    this.config = loadConfig({
      BASE_URL: this.url,
      DATA_DIR: this.#folder,
      SESSION_SECRET: "s".repeat(32),
      EVENT_SECRET: "e".repeat(32),
      GITHUB_CLIENT_ID: "client",
      GITHUB_CLIENT_SECRET: "client-secret",
      GITHUB_API_URL: gitHubUrl,
      GITHUB_WEB_URL: gitHubUrl,
      SOCKUDO_URL: this.sockudo.url,
      SOCKUDO_APP_ID: this.sockudo.appId,
      SOCKUDO_APP_KEY: this.sockudo.key,
      SOCKUDO_APP_SECRET: this.sockudo.secret,
    });
    this.github.onEvent = (event) => void this.#forward(event);
    await this.startHub();
    return this;
  }

  async startHub(): Promise<void> {
    const { config } = this;
    this.#db = openDb(join(this.#folder, "hub.db"));
    const store = new Store(this.#db, { me: config.allowedLogin });
    store.recoverAfterRestart();
    const app = createApp({
      config,
      store,
      github: createGitHubApi(config),
      signal: createSignal(config.sockudo!),
      page: servePage(fileURLToPath(new URL("../dist/web", import.meta.url)), config),
      log: () => {},
    });
    this.#hub = (await listen(app.fetch as never, this.#port)).server;
  }

  /** Stops only the hub, as a deploy does. */
  async stopHub(): Promise<void> {
    const server = this.#hub;
    this.#hub = null;
    await new Promise<void>((resolve) => {
      server?.close(() => resolve());
      if (server && "closeAllConnections" in server) server.closeAllConnections();
    });
    this.#db?.close();
  }

  async stop(): Promise<void> {
    if (this.#hub) await this.stopHub();
    this.sockudo.close();
    this.#gitHubServer?.close();
  }

  /** What claw does with an event, with less patience between tries. */
  async #forward(event: FakeEvent): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await fetch(`${this.url}/events/github`, {
          method: "POST",
          headers: {
            "x-github-event": event.name,
            "x-hub-signature-256": signEvent(this.config.eventSecret, event.body),
          },
          body: event.body,
        });
        if (response.ok) return;
      } catch {
        // The hub is down. Try again.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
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
