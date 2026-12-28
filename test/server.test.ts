import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { describe, expect, test } from "vite-plus/test";
import { safePath } from "../src/server/app.ts";
import { ConfigError, loadConfig } from "../src/server/config.ts";
import { openDb } from "../src/server/db.ts";
import { readThread } from "../src/server/github.ts";
import { Secret } from "../src/server/secret.ts";
import { sealSession, openSession } from "../src/server/session.ts";
import { signSubscription, signTrigger } from "../src/server/sockudo.ts";
import { testConfig, World } from "./world.ts";

describe("settings", () => {
  test("every problem is listed at once", () => {
    const load = () => loadConfig({ BASE_URL: "hub", SESSION_SECRET: "short", SOCKUDO_URL: "x" });
    expect(load).toThrow(ConfigError);
    for (const name of [
      "BASE_URL",
      "SESSION_SECRET",
      "EVENT_SECRET",
      "GITHUB_CLIENT_ID",
      "SOCKUDO_APP_SECRET",
    ]) {
      expect(load).toThrow(name);
    }
  });

  const enough = {
    BASE_URL: "https://hub.test/",
    SESSION_SECRET: "s".repeat(32),
    EVENT_SECRET: "e".repeat(32),
    GITHUB_CLIENT_ID: "a",
    GITHUB_CLIENT_SECRET: "b",
  };

  test("Sockudo and dev-null.sh are optional", () => {
    expect(loadConfig(enough)).toMatchObject({ sockudo: null, devNull: null });
  });

  test("one setting for dev-null.sh asks for the other two", () => {
    const load = (more: Record<string, string>) => () => loadConfig({ ...enough, ...more });
    const url = { DEVNULL_BRIDGE_URL: "https://bridge.test/" };
    expect(load(url)).toThrow(/DEVNULL_BRIDGE_TOKEN is required[^]*DEVNULL_BRIDGE_SECRET is/);
    const short = { ...url, DEVNULL_BRIDGE_TOKEN: "dnb_x", DEVNULL_BRIDGE_SECRET: "short" };
    expect(load(short)).toThrow("DEVNULL_BRIDGE_SECRET needs at least 32 characters");
    const { devNull } = load({ ...short, DEVNULL_BRIDGE_SECRET: "b".repeat(32) })();
    expect(devNull?.bridgeUrl).toBe("https://bridge.test");
  });
});

test("a secret doesn't show itself", () => {
  const secret = new Secret("hunter2");
  const shown = [String(secret), JSON.stringify({ secret }), inspect({ secret })];
  expect(shown.join()).not.toContain("hunter2");
  expect(inspect(testConfig, { depth: 9 })).not.toContain("hub-secret");
  expect(secret.reveal()).toBe("hunter2");
});

describe("signing in", () => {
  const cookieOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0]!)
      .join("; ");
  const signIn = async (world: World, next = "/") => {
    const start = await world.app.request(`/auth/login?next=${encodeURIComponent(next)}`);
    const there = await world.github.app.fetch(new Request(start.headers.get("location")!));
    const back = new URL(there.headers.get("location")!);
    return { back, cookie: cookieOf(start) };
  };

  test("brings me in and back to where I was", async () => {
    const world = new World();
    const { back, cookie } = await signIn(world, "/dtinth/claw/issues/5");
    expect(back.origin).toBe("https://hub.test");
    const done = await world.app.request(back.pathname + back.search, { headers: { cookie } });
    expect(done.headers.get("location")).toBe("/dtinth/claw/issues/5");
    const line = done.headers.getSetCookie().find((value) => value.includes("hub_session="))!;
    expect(line).toMatch(/^__Host-hub_session=/);
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/Secure/i);
    const me = await world.app.request("/api/me", { headers: { cookie: line.split(";")[0]! } });
    expect(await me.json()).toEqual({
      login: "dtinth",
      devNull: false,
      sockudo: { key: "hub-key", url: "https://sockudo.test", channel: "private-hub" },
    });
  });

  test("turns everyone else away", async () => {
    const world = new World();
    world.github.login = "stranger";
    const { back, cookie } = await signIn(world);
    const done = await world.app.request(back.pathname + back.search, { headers: { cookie } });
    expect(done.headers.get("location")).toBe("/?sign_in=refused");
    expect(done.headers.getSetCookie().join()).not.toContain("hub_session=");
  });

  test("a callback that this browser didn't ask for is refused", async () => {
    const world = new World();
    const { back } = await signIn(world);
    const done = await world.app.request(back.pathname + back.search);
    expect(done.headers.get("location")).toBe("/?sign_in=expired");
  });

  test("a cookie for another account, or sealed with another secret, opens nothing", async () => {
    const world = new World();
    const ask = async (cookie: string) =>
      (await world.app.request("/api/state", { headers: { cookie } })).status;
    expect(await ask(await world.cookie())).toBe(200);
    expect(await ask(await world.cookie("stranger"))).toBe(401);
    const forged = await sealSession(
      { login: "dtinth", token: new Secret("x") },
      new Secret("another secret"),
    );
    expect(await ask(`__Host-hub_session=${forged}`)).toBe(401);
    expect(await ask("")).toBe(401);
    expect(await openSession("nonsense", testConfig.sessionSecret)).toBeNull();
  });

  test("the way back stays on this site", () => {
    expect(safePath("/c/1")).toBe("/c/1");
    for (const path of ["//evil.test", "/\\evil.test", "https://evil.test", "", undefined]) {
      expect(safePath(path)).toBe("/");
    }
  });
});

test("a request without the page's header can't change anything", async () => {
  const world = new World();
  const response = await world.app.request("/api/channels", {
    method: "POST",
    headers: { cookie: await world.cookie(), "content-type": "text/plain" },
    body: '{"link":"dtinth/claw#5"}',
  });
  expect(response.status).toBe(403);
});

describe("Sockudo signatures", () => {
  // The examples that Pusher publishes for its protocol.
  const config = {
    appId: "3",
    key: "278d425bdf160c739803",
    secret: new Secret("7ad3773142a6692b25b8"),
    url: "",
    apiUrl: "",
  };
  test("a subscription", () => {
    expect(signSubscription(config, "1234.1234", "private-foobar")).toBe(
      "278d425bdf160c739803:58df8b0c36d6982b82c3ecf6b4662e34fe8c25bba48f5369f135bf843651c3a4",
    );
  });
  test("an event", () => {
    const body = '{"name":"foo","channels":["project-3"],"data":"{\\"some\\":\\"data\\"}"}';
    const query = signTrigger(config, body, 1353088179);
    expect(query).toContain("body_md5=ec365a775a4cd0599faeb73354201b6f");
    expect(query).toContain(
      "auth_signature=da454824c97ba181a32ccc17a72625ba02771f50b50e1e7430e47a1f3f457e6c",
    );
  });
  test("only the page's own channel is signed, and only when signed in", async () => {
    const world = new World();
    const ask = (channel: string) =>
      world.call("POST", "/sockudo/auth", { socketId: "1.2", channel });
    expect((await ask("private-hub")).status).toBe(200);
    expect((await ask("private-box-homelab")).status).toBe(403);
    const response = await world.call("POST", "/sockudo/auth", {
      socketId: "1.2:private-other",
      channel: "private-hub",
    });
    expect(response.status).toBe(400);
  });
});

test("the file keeps its data when it is opened again", () => {
  const path = join(mkdtempSync(join(tmpdir(), "hub-")), "hub.db");
  const first = openDb(path);
  first.exec(
    "INSERT INTO threads VALUES (1,'github','a/b#1','a/b',1,'issue','T','','open',0,0,0,'','',0)",
  );
  first.close();
  const second = openDb(path);
  expect(second.prepare("SELECT COUNT(*) AS n FROM threads").get()).toEqual({ n: 1 });
  second.exec("PRAGMA user_version = 99");
  second.close();
  expect(() => openDb(path)).toThrow("newer version");
});

test("a pull request reads the same from both of GitHub's shapes", () => {
  const common = { number: 7, title: "T", html_url: "u", updated_at: "2026-12-25T00:00:00Z" };
  const merged = "2026-12-25T00:00:00Z";
  expect(
    readThread("a/b", false, { ...common, state: "closed", pull_request: { merged_at: merged } }),
  ).toMatchObject({ kind: "pull", state: "merged" });
  expect(readThread("a/b", false, { ...common, state: "closed", merged_at: null })).toMatchObject({
    kind: "pull",
    state: "closed",
  });
  expect(readThread("a/b", false, { ...common, state: "open" })).toMatchObject({ kind: "issue" });
});
