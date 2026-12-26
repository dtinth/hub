import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { FakeSockudo } from "../dev/fakeSockudo.ts";
import { GitHubUnclearError, createGitHubApi } from "../src/server/github.ts";
import { servePage } from "../src/server/page.ts";
import { Secret } from "../src/server/secret.ts";
import { createSignal } from "../src/server/sockudo.ts";
import { testConfig } from "./world.ts";

describe("the signal", () => {
  let sockudo: FakeSockudo;
  const logs: string[] = [];
  const signal = (change: { secret?: string; apiUrl?: string } = {}) =>
    createSignal(
      {
        appId: sockudo.appId,
        key: sockudo.key,
        secret: new Secret(change.secret ?? sockudo.secret),
        url: sockudo.url,
        apiUrl: change.apiUrl ?? sockudo.url,
      },
      { delayMs: 5, log: (line) => void logs.push(line) },
    );
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
  };
  beforeEach(async () => {
    logs.length = 0;
    sockudo = await new FakeSockudo().listen();
  });
  afterEach(() => sockudo.close());

  test("several changes at once are one signal, and it says nothing about them", async () => {
    const news = signal();
    news.changed();
    news.changed();
    news.changed();
    await until(() => sockudo.log.length > 0);
    expect(sockudo.log).toEqual(["changed on private-hub: {}"]);
    news.changed();
    await until(() => sockudo.log.length > 1);
    expect(sockudo.log).toHaveLength(2);
  });

  test("a wrong secret, or no Sockudo at all, only leaves a line in the log", async () => {
    signal({ secret: "wrong" }).changed();
    await until(() => logs.length > 0);
    expect(logs[0]).toMatch(/refused a signal \(401\)/);
    signal({ apiUrl: "http://127.0.0.1:1" }).changed();
    await until(() => logs.length > 1);
    expect(logs[1]).toMatch(/can't be reached/);
  });
});

describe("the page's files", () => {
  const folder = mkdtempSync(join(tmpdir(), "hub-page-"));
  mkdirSync(join(folder, "web/assets"), { recursive: true });
  writeFileSync(join(folder, "web/index.html"), "<main>");
  writeFileSync(join(folder, "web/assets/a.js"), "1");
  writeFileSync(join(folder, "private.json"), '"outside"');
  const app = new Hono().use(servePage(join(folder, "web"), testConfig));

  test("any address gets the page, with a policy that only lets its own code run", async () => {
    const response = await app.request("/dtinth/dt.in.th/issues/5");
    expect(await response.text()).toBe("<main>");
    const policy = response.headers.get("content-security-policy")!;
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("connect-src 'self' wss://sockudo.test;");
    expect(policy).toContain("frame-ancestors 'none'");
  });

  test("files with a hash in their name are kept for good, and missing ones aren't the page", async () => {
    const file = await app.request("/assets/a.js");
    expect(file.headers.get("cache-control")).toContain("immutable");
    expect(file.headers.get("content-type")).toContain("javascript");
    expect((await app.request("/assets/old.js")).status).toBe(404);
  });

  test("nothing outside the folder is served", async () => {
    for (const path of ["/..%2fprivate.json", "/assets/..%2f..%2fprivate.json", "/%"]) {
      const response = await app.request(path);
      expect(await response.text()).not.toContain("outside");
    }
  });
});

test("an answer from GitHub that makes no sense is unclear, not a refusal", async () => {
  const token = new Secret("x");
  const answer = (body: string, status = 200) =>
    createGitHubApi(testConfig, { fetch: async () => new Response(body, { status }) });
  const post = (body: string, status?: number) =>
    answer(body, status).postComment(token, "a/b", 1, "hello");
  await expect(post("<html>")).rejects.toThrow(GitHubUnclearError);
  await expect(post("{}")).rejects.toThrow(GitHubUnclearError);
  await expect(post("oops", 502)).rejects.toThrow(GitHubUnclearError);
  await expect(post('{"message":"Locked"}', 403)).rejects.toMatchObject({
    status: 403,
    message: "Locked",
  });
});
