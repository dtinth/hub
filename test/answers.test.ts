/** Agents answer through the hub, and claw posts for them. */
import { beforeEach, describe, expect, test } from "vite-plus/test";
import type { FakeIssue } from "../dev/fakeGitHub.ts";
import { ClawUnclearError, createClaw } from "../src/server/claw.ts";
import { Secret } from "../src/server/secret.ts";
import { testConfig, World } from "./world.ts";

const LINK = "https://github.com/dtinth/claw/issues/12";
const BOT = "dtinth-claw[bot]";

let world: World;
let issue: FakeIssue;
let channel: string;

beforeEach(async () => {
  world = new World();
  world.knowsClaw = true;
  world.start();
  issue = world.github.addIssue({ repo: "dtinth/claw", number: 12, login: BOT });
  world.tick();
  channel = await world.bind(LINK);
  await world.call("PATCH", `/channels/${channel}`, { agent: "claw-12" });
  await world.pair("claw-12");
  await world.settle();
  world.tick();
});

const answer = (text: string, more = {}) =>
  world.tool("answer", { agent: "claw-12", channel, text, ...more });
const posted = () =>
  issue.comments.filter(({ login }) => login === BOT).map((comment) => comment.body);
const turn = async () => (await world.channel(channel)).channel.turn;
const outbox = async () => (await world.channel(channel)).outbox;
/** What the hub does each minute. */
const tryAgain = async () => {
  world.tick();
  await world.courier.postAnswers();
};

describe("an agent's answer", () => {
  test("goes to the issue as the bot, and hands me the turn when it tags me", async () => {
    await world.send(channel, "Please go on");
    world.tick();
    expect((await world.tool("read", { agent: "claw-12" })).text).toContain(
      "Answer with the answer tool, and mention @dtinth",
    );
    expect(await answer("Working on it")).toEqual({
      text: `Posted on ${LINK}.`,
      isError: false,
    });
    expect(await turn()).toBe("agent");
    world.tick();
    await answer("@dtinth which one?");
    expect(await turn()).toBe("me");
    expect(posted()).toEqual(["Working on it", "@dtinth which one?"]);
    const { messages, channel: summary } = await world.channel(channel);
    expect(messages.at(-1)).toMatchObject({ author: BOT, authorKind: "agent" });
    expect(summary.unread).toBe(2);
    // GitHub's own copies of both are no news.
    expect(new Set(await world.deliverAll())).toEqual(new Set(["duplicate"]));
    expect(await outbox()).toEqual([]);
    expect(posted()).toHaveLength(2);
  });

  test("needs no sign-in of mine, and outlasts everything that expires", async () => {
    world.tick(400 * 24 * 60 * 60);
    world.github.token = "gho_another";
    world.start();
    expect((await answer("Still here")).isError).toBe(false);
    expect(posted()).toEqual(["Still here"]);
  });

  test("isn't posted twice when claw's answer gets lost", async () => {
    world.claw.failures.push("lost_answer");
    expect((await answer("@dtinth done")).text).toContain("goes on trying by itself");
    expect(posted()).toEqual(["@dtinth done"]);
    expect(await outbox()).toMatchObject([{ state: "unsure", senderKind: "agent" }]);
    await tryAgain();
    expect(posted()).toEqual(["@dtinth done"]);
    expect(await outbox()).toEqual([]);
    expect(await turn()).toBe("me");
  });

  test("counts as posted when GitHub's event comes before claw's answer does", async () => {
    await world.send(channel, "go");
    await world.deliverAll();
    world.claw.failures.push("lost_answer");
    await answer("@dtinth done");
    expect(await turn()).toBe("agent");
    expect(await world.deliverAll()).toEqual(["own"]);
    expect(await turn()).toBe("me");
    expect(await outbox()).toEqual([]);
    await tryAgain();
    expect(world.claw.requests).toHaveLength(1);
  });

  test("isn't posted twice when the session sends it again", async () => {
    await answer("Done");
    world.tick();
    expect((await answer("Done")).text).toContain("Posted");
    expect(posted()).toEqual(["Done"]);
    world.tick(11 * 60);
    await answer("Done");
    expect(posted()).toEqual(["Done", "Done"]);
  });

  test("waits while claw is away, also through a restart, and keeps its order", async () => {
    world.claw.failures.push(500, 500, 503);
    await answer("One");
    await answer("Two");
    expect(world.claw.requests).toHaveLength(1);
    world.start();
    await tryAgain();
    await tryAgain();
    expect(posted()).toEqual([]);
    await tryAgain();
    expect(posted()).toEqual(["One", "Two"]);
    expect(await outbox()).toEqual([]);
  });

  test("tells the agent when GitHub refuses it, and leaves nothing behind", async () => {
    await world.send(channel, "go");
    world.claw.failures.push(422);
    expect(await answer("@dtinth done")).toEqual({
      text: "Not posted. claw couldn't post it: Something is off",
      isError: true,
    });
    expect(await outbox()).toEqual([]);
    // Nobody is told of an answer that never came.
    expect(await turn()).toBe("agent");
  });

  test("that fails later stays on the page, where I can send or drop it", async () => {
    world.claw.failures.push(500, 422);
    await answer("One");
    await tryAgain();
    const [stuck] = await outbox();
    expect(stuck).toMatchObject({ state: "failed", senderKind: "agent" });
    expect((await world.state()).channels[0]?.unsent).toBe(1);
    await world.call("POST", `/outbox/${stuck!.id}/retry`);
    await world.settle();
    expect(posted()).toEqual(["One"]);
  });

  test("is refused when it is empty, too long, or for somebody else's channel", async () => {
    world.github.addIssue({ repo: "dtinth/hub", number: 2 });
    const other = await world.bind("dtinth/hub#2");
    expect((await answer("Hello", { channel: other })).isError).toBe(true);
    expect((await answer("Hello", { agent: "nobody" })).isError).toBe(true);
    expect((await answer(" \n")).isError).toBe(true);
    expect((await answer("x".repeat(65_537))).isError).toBe(true);
    await world.call("DELETE", "/agents/claw-12/session");
    expect((await answer("Hello")).isError).toBe(true);
    expect(world.claw.requests).toEqual([]);
  });
});

describe("a pass from claw", () => {
  test("a pass that claw cancelled is replaced the next time I open the page", async () => {
    world.claw.passes.clear();
    expect((await answer("One")).text).toContain("goes on trying by itself");
    expect(await outbox()).toMatchObject([
      { state: "queued", error: expect.stringContaining("wants a new pass") as string },
    ]);
    await tryAgain();
    expect(posted()).toEqual([]);
    await world.call("POST", "/catch-up");
    await world.settle();
    expect(posted()).toEqual(["One"]);
    expect((await world.state()).channels[0]?.answerProblem).toBeNull();
  });

  test("where claw can't post, the page says why and the agent comments by itself", async () => {
    world.claw.missing.add("dtinth/other");
    world.github.addIssue({ repo: "dtinth/other", number: 1 });
    const other = await world.bind("dtinth/other#1");
    await world.call("PATCH", `/channels/${other}`, { agent: "claw-12" });
    await world.settle();
    const summary = (await world.channel(other)).channel;
    expect(summary.answerProblem).toBe("the app isn't installed on dtinth/other");
    expect((await answer("Hello", { channel: other })).text).toContain("claw exec");
    const { text } = await world.tool("read", { agent: "claw-12", channel: other });
    expect(text).toContain("through claw exec");
  });

  test("a hub that doesn't know claw offers no answers", async () => {
    world.knowsClaw = false;
    world.start();
    const key = await world.connectorKey();
    const list = await world.mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, key);
    expect(await list.text()).not.toContain('"answer"');
    expect((await answer("Hello")).isError).toBe(true);
    expect(posted()).toEqual([]);
  });

  test("an answer from claw that makes no sense is unclear, not a refusal", async () => {
    const claw = (body: string, status: number) =>
      createClaw(
        { ...testConfig, clawUrl: "https://claw.test" },
        { fetch: async () => new Response(body, { status }) },
      );
    const post = (body: string, status = 200) =>
      claw(body, status).postComment(new Secret("pass"), "hello", null);
    // Cloudflare's own pages can carry any status.
    await expect(post("<html>", 403)).rejects.toThrow(ClawUnclearError);
    await expect(post("<html>")).rejects.toThrow(ClawUnclearError);
    await expect(post("{}")).rejects.toThrow(ClawUnclearError);
    await expect(claw("{}", 200).makePass(new Secret("x"), "a/b", 1)).rejects.toThrow(
      ClawUnclearError,
    );
    await expect(post('{"error":"Locked"}', 422)).rejects.toMatchObject({ status: 422 });
  });
});
