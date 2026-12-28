/** A session with the mod against the whole hub. Only Claude Code itself and GitHub are stand-ins. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { FakeSession } from "../dev/fakeSession.ts";
import { hubAddress } from "../mod/hooks/words.ts";
import type { PairingView } from "../src/shared/types.ts";
import { World } from "./world.ts";

const ONE = "0f9a1c2e-1111-4222-8333-abcdefabcdef";
const TWO = "0f9a1c2e-2222-4222-8333-abcdefabcdef";
const THREE = "0f9a1c2e-3333-4222-8333-abcdefabcdef";

let world: World;
let channel: string;
let running: FakeSession[];

beforeEach(async () => {
  world = new World();
  world.holdMs = 100;
  world.knowsClaw = true;
  world.start();
  world.github.addIssue({ repo: "dtinth/hub", number: 2, login: "dtinth" });
  world.tick();
  channel = await world.bind("https://github.com/dtinth/hub/issues/2");
  running = [];
});
afterEach(() => {
  for (const session of running) session.stop();
});

/** Every process loads the mod afresh. */
async function open(id = ONE, store?: Map<string, unknown>): Promise<FakeSession> {
  vi.resetModules();
  const { register } = await import("../mod/hooks/register.ts");
  const request = (path: string, init: RequestInit) => world.app.request(path, init);
  const session = new FakeSession({ register, id, request, ...(store ? { store } : {}) });
  running.push(session);
  await session.start();
  return session.live();
}

async function askForCode(session: FakeSession): Promise<string> {
  return (await session.hub()).match(/\/pair\/(\w+)/)![1]!;
}
const approve = (code: string, agent = "hub-2", to = channel) =>
  world.call("POST", `/pairings/${code}`, { channel: to, agent });

async function pairedSession(id = ONE, agent = "hub-2"): Promise<FakeSession> {
  const session = await open(id);
  await approve(await askForCode(session), agent);
  await vi.waitFor(() => expect(session.log.at(-1)).toContain(`this session is ${agent}`));
  return session;
}
const wake = async (agent = "hub-2") => (await world.agent(agent))?.wake;
/** Long enough for anything that shouldn't happen. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 250));

describe("pairing with a code", () => {
  test("the page shows who asks, and the session is in once I approve", async () => {
    const session = await open();
    const said = await session.hub();
    const code = said.match(/\/pair\/(\w+)/)![1]!;
    expect(said).toContain(`https://hub.test/pair/${code}`);
    expect(await session.hub()).toBe(said);
    const typed = `${code.slice(0, 3)}-${code.slice(3)}`.toLowerCase();
    const view = (await (await world.call("GET", `/pairings/${typed}`)).json()) as PairingView;
    expect(view).toEqual({
      code,
      kind: "session",
      box: "homelab",
      folder: "/home/dtinth/w/hub",
      askedAt: world.now,
    });

    expect((await approve(code)).status).toBe(201);
    await vi.waitFor(() => expect(session.log.at(-1)).toContain("this session is hub-2"));
    expect(await session.hub()).toContain("this session is hub-2");
    expect((await world.agent("hub-2"))?.paired).toMatchObject({ box: "homelab", withMod: true });
    expect((await world.channel(channel)).channel.agent).toBe("hub-2");
    // A code works once.
    expect((await approve(code)).status).toBe(404);
  });

  test("a code that nobody approves ends, and lets nobody in", async () => {
    const session = await open();
    const code = await askForCode(session);
    expect(await session.tool("read")).toContain("isn't paired");
    world.tick(10 * 60);
    expect((await approve(code)).status).toBe(404);
    await vi.waitFor(() => expect(session.log.at(-1)).toContain("The code has ended"));
    expect(session.store.size).toBe(0);
    expect(await askForCode(session)).not.toBe(code);
  });

  test("only I can look a code up or approve it", async () => {
    const code = await askForCode(await open());
    const cookie = await world.cookie("stranger");
    for (const headers of [{}, { cookie }]) {
      const all = { "x-hub": "1", "content-type": "application/json", ...headers };
      const path = `/api/pairings/${code}`;
      expect((await world.app.request(path, { headers: all })).status).toBe(401);
      const body = JSON.stringify({ channel, agent: "hub-2" });
      const answer = await world.app.request(path, { method: "POST", headers: all, body });
      expect(answer.status).toBe(401);
    }
    expect(await world.agent("hub-2")).toBeUndefined();
  });

  test("strangers can't fill the hub with questions, or ask from a page", async () => {
    const ask = (body: unknown, headers = {}) =>
      world.app.request("/session/ask", { method: "POST", headers, body: JSON.stringify(body) });
    const good = { kind: "session", box: "laptop", session: ONE };
    expect((await ask(good, { origin: "https://evil.test" })).status).toBe(403);
    expect((await ask({ ...good, session: "x" })).status).toBe(400);
    expect((await ask({ ...good, box: "<b>" })).status).toBe(400);
    expect((await ask({ ...good, folder: "x".repeat(9000) })).status).toBe(413);
    let last = 200;
    for (let i = 0; i < 201; i++) last = (await ask(good)).status;
    expect(last).toBe(429);
    world.tick(10 * 60);
    expect((await ask(good)).status).toBe(200);
  });

  test("the hub keeps no token, and one session's token opens no other channel", async () => {
    const session = await pairedSession();
    const { token } = session.store.get(`session:${ONE}`) as { token: string };
    for (const table of ["agents", "keys", "pairings", "wakes"]) {
      const rows = world.db.prepare(`SELECT * FROM ${table}`).all();
      expect(JSON.stringify(rows)).not.toContain(token);
    }
    world.github.addIssue({ repo: "dtinth/claw", number: 12, login: "dtinth" });
    const other = await world.bind("https://github.com/dtinth/claw/issues/12");
    expect(await session.tool("read", { channel: other })).toContain("no channel with that ID");
    expect(await session.tool("answer", { channel: other, text: "Hi" })).toContain("no channel");
    const mcp = await world.mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token);
    expect(mcp.status).toBe(401);
    expect((await world.askAsBox(token, {})).status).toBe(401);
  });
});

describe("messages", () => {
  test("what I write starts a turn at once, and the answer goes to GitHub as the bot", async () => {
    world.holdMs = 5000;
    world.start();
    const session = await pairedSession();
    const requests = session.requests;
    const before = performance.now();
    await world.send(channel, "/help me with the word mango");
    await vi.waitFor(() => expect(session.turns).toHaveLength(1), { interval: 5 });
    expect(performance.now() - before).toBeLessThan(500);
    expect(session.requests - requests).toBeLessThan(3);
    expect(session.turns[0]).toMatch(/^The user wrote to you in the hub/);
    expect(session.turns[0]).toMatch(/NEW, dtinth.*\n\/help me with the word mango$/);
    expect(session.turns[0]).toContain("mcp__hub-channel__answer");

    const id = session.turns[0]!.match(/Channel ([\w-]+)\./)![1]!;
    expect(await session.tool("answer", { channel: id, text: "@dtinth mango" })).toContain(
      "Posted on https://github.com/dtinth/hub/issues/2",
    );
    expect(world.github.issues[0]!.comments.at(-1)).toMatchObject({
      body: "@dtinth mango",
      login: "dtinth-claw[bot]",
    });
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "rung" }));
    await session.endTurn();
    await world.deliverAll();
    await aMoment();
    expect(session.turns).toHaveLength(1);
  });

  test("messages written while Claude works go in one after another, each once", async () => {
    const session = await pairedSession();
    session.type("Something long");
    await world.send(channel, "First");
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "ringing" }));
    world.tick(1);
    await world.send(channel, "Second");
    world.tick(1);
    await world.send(channel, "Third");
    await aMoment();
    expect(session.turns).toHaveLength(1);
    await session.endTurn();
    expect(session.turns[1]).toMatch(/\nFirst$/);
    await session.endTurn();
    await vi.waitFor(() => expect(session.turns).toHaveLength(3));
    expect(session.turns[2]).toMatch(/\nSecond\n[^]*\nThird$/);
    expect(session.turns[2]).not.toContain("First");
  });

  test("after I stop a turn, a message waits until I type, and the page says why", async () => {
    const session = await pairedSession();
    session.type("Something long");
    await world.send(channel, "Don't lose me");
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "ringing" }));
    await session.stopTurn();
    await vi.waitFor(async () => {
      const call = await wake();
      expect(call).toMatchObject({ state: "waiting" });
      expect(call?.problem).toContain("Type something there");
    });
    expect(session.status).toContain("waits until you type something here");
    session.type("Go on");
    await session.endTurn();
    await vi.waitFor(() => expect(session.turns.at(-1)).toContain("Don't lose me"));
    await vi.waitFor(() => expect(session.status).toBeUndefined());
  });

  test("a session that listens gets the message, and a box only when it has stopped", async () => {
    const box = await world.addBox("Home lab");
    const session = await pairedSession();
    session.type("Something long");
    await world.send(channel, "First");
    expect(await world.takeCalls(box)).toEqual([]);
    await session.endTurn();
    await vi.waitFor(() => expect(session.turns).toHaveLength(2));
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "rung" }));

    session.stop();
    await aMoment();
    await world.send(channel, "Second");
    const [call] = await world.takeCalls(box);
    expect(call).toMatchObject({ place: "box", session: ONE });
    expect(call!.text).toMatch(/\nSecond$/);
    expect(call!.text).toContain("mcp__hub-channel__answer");
    // The box starts the session with that message, and the mod is back with it.
    const again = await open(ONE, session.store);
    const done = [{ id: call!.id, result: "rung" as const }];
    await world.takeCalls(box, { done });
    await aMoment();
    expect(again.turns).toEqual([]);
    await world.send(channel, "Third");
    await vi.waitFor(() => expect(again.turns).toHaveLength(1));
    expect(again.turns[0]).toMatch(/\nThird$/);
    expect(again.turns[0]).not.toContain("Second");
  });
});

describe("staying paired", () => {
  test("a restarted session goes on, and gets what I wrote in between, once", async () => {
    const session = await pairedSession();
    session.stop();
    await aMoment();
    await world.send(channel, "While you were away");
    const again = await open(ONE, session.store);
    await vi.waitFor(() => expect(again.turns).toHaveLength(1));
    expect(again.turns[0]).toContain("While you were away");
    expect(await again.hub()).toContain("this session is hub-2");
  });

  test("a message that got lost with the process comes again", async () => {
    const session = await pairedSession();
    session.type("Something long");
    await world.send(channel, "Lost?");
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "ringing" }));
    session.stop();
    const again = await open(ONE, session.store);
    await vi.waitFor(() => expect(again.turns).toHaveLength(1));
    expect(again.turns[0]).toContain("Lost?");
  });

  test("a deploy of the hub loses nothing", async () => {
    const session = await pairedSession();
    world.start();
    await world.send(channel, "After the deploy");
    await vi.waitFor(() => expect(session.turns).toHaveLength(1), { timeout: 3000 });
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "rung" }));
    expect(session.status).toBeUndefined();
  });

  test("/clear keeps the pairing, and /resume takes the other session's", async () => {
    const session = await pairedSession();
    await session.becomes(TWO, "clear");
    await world.send(channel, "Still there?");
    await vi.waitFor(async () => expect(await wake()).toMatchObject({ state: "rung" }));
    await session.endTurn();
    session.stop();
    await aMoment();
    // A box has to start the session under its new ID.
    await world.send(channel, "And now?");
    const box = await world.addBox("Home lab");
    expect(await world.takeCalls(box)).toMatchObject([{ session: TWO }]);
    await session.becomes(THREE, "resume");
    expect(await session.tool("read")).toContain("isn't paired");
  });

  test("a session that is open twice gets each message once", async () => {
    const one = await pairedSession();
    const two = await open(ONE, one.store);
    await aMoment();
    await world.send(channel, "Only once");
    await vi.waitFor(() => expect([...one.turns, ...two.turns]).toHaveLength(1));
    await aMoment();
    expect([...one.turns, ...two.turns]).toHaveLength(1);
  });

  test("removing the pairing on the page ends it at once", async () => {
    const session = await pairedSession();
    await world.call("DELETE", "/agents/hub-2/session");
    await vi.waitFor(() => expect(session.log.at(-1)).toContain("has ended this pairing"));
    expect(session.store.size).toBe(0);
    await world.send(channel, "Anyone?");
    await aMoment();
    expect(session.turns).toEqual([]);
  });

  test("/hub off ends it in the hub too", async () => {
    const session = await pairedSession();
    expect(await session.hub("off")).toBe("This session isn't paired any more.");
    expect((await world.agent("hub-2"))?.paired).toBeNull();
    expect(await session.hub("off")).toBe("This session isn't paired.");
  });

  test("another session that takes the name gets the messages, and the first one stops", async () => {
    const first = await pairedSession(ONE);
    const second = await pairedSession(TWO);
    await vi.waitFor(() => expect(first.log.at(-1)).toContain("has ended this pairing"));
    await world.send(channel, "Who hears this?");
    await vi.waitFor(() => expect(second.turns).toHaveLength(1));
    expect(first.turns).toEqual([]);
  });
});

test("the mod gives its token only to an address that nobody can listen in on", () => {
  expect(hubAddress("https://hub.dt.in.th/")).toBe("https://hub.dt.in.th");
  expect(hubAddress("http://localhost:8787")).toBe("http://localhost:8787");
  for (const typed of ["", "hub.dt.in.th", "http://hub.dt.in.th", "https://a.b/c", "https://a@b"]) {
    expect(hubAddress(typed)).toBeNull();
  }
});
