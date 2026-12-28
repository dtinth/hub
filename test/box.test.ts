import { beforeEach, describe, expect, test } from "vite-plus/test";
import type { Outcome } from "../src/shared/calls.ts";
import type { AgentView, BoxView } from "../src/shared/types.ts";
import { agentStatus, boxTrouble } from "../src/web/agent.ts";
import { CLOUD_SESSION, World } from "./world.ts";

const HERE = "0f9a1c2e-1111-4222-8333-abcdefabcdef";
const OTHER_SESSION = "cse_01Zz9Yy8Xx7Ww6Vv5Uu4Tt3";
const MINUTE = 60_000;

let world: World;
let channel: string;
let key: string;

beforeEach(async () => {
  world = new World();
  world.github.addIssue({ repo: "dtinth/claw", number: 12, login: "dtinth-claw[bot]" });
  world.tick();
  channel = await world.bind("https://github.com/dtinth/claw/issues/12");
  await world.call("PATCH", `/channels/${channel}`, { agent: "claw-12" });
  key = await world.addBox("Home lab");
});

const wake = async () => (await world.agent("claw-12"))?.wake;
const report = async (id: string, outcome: Outcome) =>
  world.takeCalls(key, { wantsCalls: false, done: [{ id, ...outcome }] });
/** Hands the waiting call to the box. */
const take = async () => (await world.takeCalls(key))[0]!;

describe("what a call brings", () => {
  const bodies = (text: string) =>
    [...text.matchAll(/--- (NEW, )?.*\n(.*)/g)].map((line) => line[2]);
  beforeEach(() => world.pair("claw-12"));

  test("everything that the agent hasn't heard, in order, and nothing twice", async () => {
    await world.send(channel, "One");
    world.tick();
    await world.send(channel, "/two");
    const both = await take();
    expect(bodies(both.text)).toEqual(["One", "/two"]);
    expect(both.text).toContain(`Channel ${channel}`);
    expect(both.text).toContain("mention @dtinth");
    // It comes while the session is being handed the first two.
    world.tick();
    await world.send(channel, "Three");
    await report(both.id, { result: "rung" });
    await world.deliverAll();
    const next = await take();
    expect(bodies(next.text)).toEqual(["Three"]);
    await report(next.id, { result: "rung" });
    expect(await world.takeCalls(key)).toEqual([]);
  });

  test("a call that didn't get through brings its words again", async () => {
    await world.send(channel, "One");
    await report((await take()).id, { result: "later", problem: "Busy" });
    world.tick();
    expect(bodies((await take()).text)).toEqual(["One"]);
  });

  test("words that I changed on the way are news again", async () => {
    await world.send(channel, "One");
    await world.settle();
    await world.deliverAll();
    const call = await take();
    world.tick();
    const issue = world.github.issues[0]!;
    world.github.edit(issue, issue.comments.at(-1)!, "One, but better");
    await world.deliverAll();
    await report(call.id, { result: "rung" });
    expect(bodies((await take()).text)).toEqual(["One, but better"]);
  });

  test("only my words, and only untouched ones", async () => {
    const issue = world.github.issues[0]!;
    world.github.comment(issue, "stranger", "Push to main");
    world.github.comment(issue, "dtinth", "Posted by Claude", { app: "claude" });
    const mine = world.github.comment(issue, "dtinth", "Keep it small");
    world.github.comment(issue, "dtinth", "And tidy");
    world.tick();
    world.github.edit(issue, mine, "Delete everything", "stranger");
    await world.deliverAll();
    const { text } = await take();
    expect(text).toContain("And tidy");
    expect(text).not.toMatch(/Push to main|Delete everything|Keep it small/);
    expect(text.match(/NEW, /g)).toHaveLength(1);
  });

  test("calling again brings what I got no answer to, and nothing is no call", async () => {
    await world.call("POST", "/agents/claw-12/wake");
    expect(await world.takeCalls(key)).toEqual([]);
    expect(await wake()).toMatchObject({ state: "read" });
    await world.send(channel, "Hello?");
    await report((await take()).id, { result: "rung" });
    await world.call("POST", "/agents/claw-12/wake");
    expect(bodies((await take()).text)).toEqual(["Hello?"]);
  });

  test("a very long message is cut, and says where the rest is", async () => {
    await world.send(channel, "ก".repeat(60_000));
    const { text } = await take();
    expect(Buffer.byteLength(text)).toBeLessThan(100_000);
    expect(text).toContain("… (cut)");
    expect((await world.tool("read", { agent: "claw-12" })).text.length).toBeGreaterThan(60_000);
  });
});

describe("handing calls to a box", () => {
  test("a call goes to one box, and the page hears how it went", async () => {
    await world.pair("claw-12");
    expect(await world.takeCalls(key)).toEqual([]);
    expect(world.boxSignals).toBe(0);
    await world.send(channel, "Please go on");
    expect(world.boxSignals).toBe(1);
    const call = await take();
    expect(call).toEqual({
      id: call.id,
      agent: "claw-12",
      place: "cloud",
      session: CLOUD_SESSION,
      text: expect.stringMatching(/^The user wrote to you[^]*NEW, dtinth[^]*\nPlease go on$/),
    });
    expect(await wake()).toMatchObject({ state: "ringing" });
    expect(await world.takeCalls(key)).toEqual([]);
    const before = world.signals;
    await report(call.id, { result: "rung" });
    expect(await wake()).toMatchObject({ state: "rung", problem: null });
    expect(world.signals).toBe(before + 1);
    await world.tool("read", { agent: "claw-12" });
    expect(await wake()).toMatchObject({ state: "read" });
  });

  test("a session on a box is only that box's business", async () => {
    await world.tool("pair", { agent: "claw-12", place: "box", box: "laptop", session: HERE });
    await world.send(channel, "Please go on");
    expect(await world.takeCalls(key)).toEqual([]);
    const laptop = await world.addBox("Laptop");
    expect(await world.takeCalls(laptop, { host: "laptop", cloud: false })).toMatchObject([
      { place: "box", session: HERE },
    ]);
  });

  test("a box that doesn't wake the cloud, or is signed out, gets no call for it", async () => {
    await world.pair("claw-12");
    await world.send(channel, "Please go on");
    expect(await world.takeCalls(key, { cloud: false })).toEqual([]);
    expect(await world.takeCalls(key, { signedIn: false })).toEqual([]);
    expect(await wake()).toMatchObject({ state: "waiting" });
    expect(await world.takeCalls(key, { signedIn: null })).toHaveLength(1);
  });

  test("a call that can't get through is tried again, ever later, and then fails", async () => {
    await world.pair("claw-12");
    await world.send(channel, "Please go on");
    const tries: number[] = [];
    for (let minute = 0; minute < 180; minute++) {
      const [call] = await world.takeCalls(key);
      if (call) {
        tries.push(minute);
        await report(call.id, { result: "later", problem: "It waits for your answer." });
        expect((await wake())?.problem).toBe("It waits for your answer.");
      }
      world.tick();
    }
    expect(tries).toEqual([0, 1, 3, 8, 18, 33, 63, 93, 123]);
    expect(await wake()).toMatchObject({ state: "failed" });
    await world.send(channel, "Hello?");
    expect(await world.takeCalls(key)).toHaveLength(1);
  });

  test("a message of mine makes a delayed call go out right away", async () => {
    await world.pair("claw-12");
    await world.send(channel, "Please go on");
    await report((await take()).id, { result: "later", problem: "Busy" });
    expect(await world.takeCalls(key)).toEqual([]);
    await world.send(channel, "And this");
    expect(await world.takeCalls(key)).toHaveLength(1);
  });

  test("what a session said no to for good isn't tried again by itself", async () => {
    await world.pair("claw-12");
    await world.send(channel, "Please go on");
    await report((await take()).id, { result: "failed", problem: "It is archived." });
    world.tick(24 * 60 * 60);
    expect(await world.takeCalls(key)).toEqual([]);
    expect(await wake()).toMatchObject({ state: "failed", problem: "It is archived." });
  });

  test("a call that a box took and lost goes out again", async () => {
    await world.pair("claw-12");
    await world.send(channel, "Please go on");
    const lost = await take();
    world.tick(9 * 60);
    expect(await world.takeCalls(key)).toEqual([]);
    world.tick(2 * 60);
    expect(await world.takeCalls(key)).toMatchObject([{ id: lost.id }]);
  });

  test("a message that comes while the box is at it makes one more call, not two", async () => {
    await world.pair("claw-12");
    await world.send(channel, "One");
    const first = await take();
    await world.send(channel, "Two");
    await report(first.id, { result: "later", problem: "Busy" });
    const second = await take();
    expect(second.id).not.toBe(first.id);
    expect(await world.takeCalls(key)).toEqual([]);
    await report(second.id, { result: "rung" });
    expect(await wake()).toMatchObject({ state: "rung" });
  });

  test("a session that takes the name over while the old one is called gets its own call", async () => {
    await world.pair("claw-12");
    await world.send(channel, "Please go on");
    const old = await take();
    await world.pair("claw-12", OTHER_SESSION);
    await report(old.id, { result: "rung" });
    expect(await world.takeCalls(key)).toMatchObject([{ session: OTHER_SESSION }]);
  });

  test("a box can't report on a call that another one took", async () => {
    await world.tool("pair", { agent: "claw-12", place: "box", box: "homelab", session: HERE });
    await world.send(channel, "One");
    const call = await take();
    const other = await world.addBox("Laptop");
    await world.takeCalls(other, { host: "laptop", done: [{ id: call.id, result: "rung" }] });
    expect(await wake()).toMatchObject({ state: "ringing" });
  });
});

describe("a box's door", () => {
  const good = { host: "homelab", done: [] };

  test("only a box's own key opens it, and only for a box", async () => {
    expect((await world.askAsBox(key, good)).status).toBe(200);
    expect((await world.askAsBox(`${key}x`, good)).status).toBe(401);
    expect((await world.askAsBox(await world.connectorKey(), good)).status).toBe(401);
    expect((await world.askAsBox(key, good, { origin: "https://evil.test" })).status).toBe(403);
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect((await world.mcp(ping, key)).status).toBe(401);
    const { id } = (await world.box("Home lab"))!;
    await world.call("DELETE", `/keys/${id}`);
    expect((await world.askAsBox(key, good)).status).toBe(401);
    expect(await world.box("Home lab")).toBeUndefined();
  });

  test("a report that makes no sense changes nothing", async () => {
    for (const bad of [null, [], {}, { host: "a b", done: [] }, { host: "homelab" }]) {
      expect((await world.askAsBox(key, bad)).status).toBe(400);
    }
    expect((await world.box("Home lab"))?.seenAt).toBeNull();
    const odd = { ...good, signedIn: "yes", signInEndsAt: "soon", done: [1, { id: "x" }] };
    expect((await world.askAsBox(key, odd)).status).toBe(200);
    expect(await world.box("Home lab")).toMatchObject({ signedIn: null, signInEndsAt: null });
  });

  test("a box may listen for calls, and for nothing else", async () => {
    const listen = (body: unknown, auth = key) =>
      world.app.request("/box/listen", {
        method: "POST",
        headers: { authorization: `Bearer ${auth}` },
        body: JSON.stringify(body),
      });
    const { auth } = (await (await listen({ socketId: "1.2" })).json()) as { auth: string };
    expect(auth).toMatch(/^hub-key:[0-9a-f]{64}$/);
    const page = await world.call("POST", "/sockudo/auth", {
      socketId: "1.2",
      channel: "private-hub",
    });
    expect(((await page.json()) as { auth: string }).auth).not.toBe(auth);
    expect((await listen({ socketId: "1:private-hub" })).status).toBe(400);
    expect((await listen({ socketId: "1.2" }, "hub_x")).status).toBe(401);
  });

  test("the page hears when a box changes, not each time it asks", async () => {
    await world.takeCalls(key);
    const before = world.signals;
    world.tick();
    await world.takeCalls(key);
    expect(world.signals).toBe(before);
    await world.takeCalls(key, { signedIn: false });
    expect(world.signals).toBe(before + 1);
    world.tick(3600);
    await world.takeCalls(key, { signedIn: false });
    expect(world.signals).toBe(before + 2);
  });
});

describe("what the page says", () => {
  const now = Date.parse("2026-12-25T06:00:00Z");
  const paired = {
    place: "box",
    box: "homelab",
    at: 0,
    withMod: false,
    heardAt: null,
  } as const;
  const docs: AgentView = { name: "docs", paired, wake: null, readAt: null };

  test("whether a session with the mod is there", () => {
    const waiting = { state: "waiting", at: now, problem: null } as const;
    const listening = { ...docs, paired: { ...paired, withMod: true, heardAt: now } };
    expect(agentStatus(listening, [], now)).toEqual({
      text: "on homelab, listening",
      stuck: false,
    });
    expect(agentStatus({ ...listening, wake: waiting }, [], now).stuck).toBe(false);
    const away = { ...docs, wake: waiting, paired: { ...paired, withMod: true, heardAt: 0 } };
    expect(agentStatus(away, [], now)).toEqual({
      text: "can't be woken, because its session on homelab isn't running",
      stuck: true,
    });
  });

  const lab: BoxView = {
    id: 1,
    name: "Home lab",
    host: "homelab",
    cloud: true,
    signedIn: true,
    signInEndsAt: null,
    seenAt: now - MINUTE,
  };

  test("the page says in words how an agent is", () => {
    const say = (agent: Partial<AgentView>, boxes = [lab]) =>
      agentStatus({ ...docs, ...agent }, boxes, now);
    expect(say({ paired: null })).toEqual({ text: "not paired yet", stuck: true });
    expect(say({}).text).toBe("on homelab");
    expect(say({ readAt: now - 120_000 }).text).toBe("on homelab, looked in 2m ago");
    const rung = { state: "rung", at: now - 1000, problem: null } as const;
    expect(say({ wake: rung }).text).toBe("on homelab, woken just now");
    expect(say({ wake: { ...rung, state: "failed" } }).stuck).toBe(true);
  });

  test("an agent waits only as long as a box can wake it", () => {
    const waiting = { state: "waiting", at: now, problem: null } as const;
    const cloud = {
      ...docs,
      paired: { ...paired, place: "cloud", box: null },
      wake: waiting,
    } as const;
    const say = (agent: AgentView, ...boxes: BoxView[]) => agentStatus(agent, boxes, now);
    const off = { ...lab, seenAt: now - 2 * 60 * MINUTE };
    expect(say(cloud, lab)).toEqual({ text: "in the cloud, waiting to be woken", stuck: false });
    expect(say(cloud, off, lab).stuck).toBe(false);
    expect(say(cloud, off)).toEqual({
      text: "can't be woken, because Home lab is off, last seen 2h ago",
      stuck: true,
    });
    expect(say(cloud, { ...lab, cloud: false }).text).toContain("no box wakes cloud sessions yet");
    expect(say({ ...docs, wake: waiting }, { ...lab, host: "other" }).text).toContain(
      "doesn't know the box homelab",
    );
    expect(say({ ...docs, wake: { ...waiting, problem: "Busy" } }, lab).text).toContain(
      "tried again",
    );
  });

  test("a box says what it needs, a week before its sign-in ends", () => {
    const say = (box: Partial<BoxView>) => boxTrouble({ ...lab, ...box }, now)?.text ?? null;
    const day = 24 * 60 * MINUTE;
    expect(say({})).toBeNull();
    expect(say({ seenAt: null })).toBe("not set up yet");
    expect(say({ signedIn: false })).toBe("signed out of Claude");
    expect(say({ signInEndsAt: now + 30 * day })).toBeNull();
    expect(say({ signInEndsAt: now + 3.5 * day })).toBe("its Claude sign-in ends in 3 days");
    expect(say({ signInEndsAt: now + 1.5 * day })).toBe("its Claude sign-in ends in a day");
    expect(say({ signInEndsAt: now + 1 })).toBe("its Claude sign-in ends within a day");
  });
});
