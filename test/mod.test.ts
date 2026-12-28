import { beforeEach, describe, expect, test } from "vite-plus/test";
import { FakeIssue, FakeSession } from "../dev/fakeSession.ts";
import { readLink } from "../mod/hooks/thread.ts";

const LINK = "https://github.com/dtinth/hub/issues/2";

let issue: FakeIssue;
let session: FakeSession;

beforeEach(async () => {
  issue = new FakeIssue();
  issue.write("Written long before");
  session = await new FakeSession(issue).start();
});

const follow = async () => {
  expect(await session.hub(LINK)).toContain(`follows ${LINK} from now on`);
};

test("a message in the hub starts a turn in the session, and the answer goes back", async () => {
  await follow();
  await session.look();
  expect(session.turns).toEqual([]);

  issue.write("Reply with the word mango");
  await session.look();
  expect(session.turns).toHaveLength(1);
  expect(session.turns[0]).toContain(LINK);
  expect(session.turns[0]).toContain("\n\nReply with the word mango\n\n");

  expect(await session.answer("@dtinth mango")).toBe(`Posted on ${LINK}.`);
  expect(issue.comments.at(-1)).toMatchObject({
    body: "@dtinth mango",
    user: { login: "dtinth-claw[bot]" },
  });
  await session.endTurn();
  await session.look();
  expect(session.turns).toHaveLength(1);
});

test("messages written while Claude works wait, and arrive in order", async () => {
  await follow();
  session.type("Something long");
  issue.write("First");
  await session.look();
  issue.write("Second");
  await session.look();
  expect(session.turns).toHaveLength(1);

  await session.endTurn();
  expect(session.turns[1]).toContain("First");
  await session.endTurn();
  await session.look();
  expect(session.turns[2]).toContain("Second");
  expect(session.turns).toHaveLength(3);
});

test("a message isn't lost when the user stops the turn it waits for", async () => {
  await follow();
  session.type("Something long");
  issue.write("Don't lose me");
  await session.look();
  await session.stopTurn();
  await session.look();
  await session.look();
  expect(session.status).toContain("waits until you type something here");

  session.type("Go on");
  await session.endTurn();
  await session.look();
  expect(session.turns.at(-1)).toContain("Don't lose me");
  expect(session.status).toBeUndefined();
});

test("only the user's own words start a turn", async () => {
  await follow();
  issue.write("From a stranger", { login: "somebody" });
  issue.write("From the bot", { login: "dtinth-claw[bot]", app: "dtinth-claw" });
  issue.write("From an agent in my name", { app: "claude" });
  issue.edit(issue.write("Harmless"), "Changed by who knows whom");
  await session.look();
  expect(session.turns).toEqual([]);
  expect(session.log).toEqual([expect.stringContaining("was edited, so Claude doesn't get it")]);

  issue.write("By hand, through claw's page", { app: "dtinth-claw" });
  await session.look();
  expect(session.turns).toEqual([expect.stringContaining("By hand, through claw's page")]);
});

describe("the tie", () => {
  test("a restarted session goes on, and gets what was written in between, once", async () => {
    await follow();
    issue.write("Before");
    await session.look();
    const { store } = session;

    issue.write("While it was away");
    const restarted = await new FakeSession(issue, { store }).start();
    await restarted.look();
    expect(restarted.turns).toHaveLength(1);
    expect(restarted.turns[0]).toContain("While it was away");
    expect(restarted.turns[0]).not.toContain("Before");
  });

  test("another session on the same computer hears nothing", async () => {
    await follow();
    const other = await new FakeSession(issue, { id: "two", store: session.store }).start();
    issue.write("Only for one");
    await other.look();
    expect(other.turns).toEqual([]);
    expect(await other.answer("Hello")).toContain("Not posted.");
    expect(await other.hub()).toContain("follows no channel");
  });

  test("/clear keeps it, and /resume takes the other session's", async () => {
    await follow();
    await session.becomes("cleared", "clear");
    expect(await session.hub()).toContain(LINK);
    expect([...session.store.keys()]).toEqual(["session:cleared"]);
    await session.becomes("elsewhere", "resume");
    expect(await session.hub()).toContain("follows no channel");
    await session.becomes("cleared", "resume");
    expect(await session.hub()).toContain(LINK);
  });

  test("/hub off ends it", async () => {
    await follow();
    await session.hub("off");
    issue.write("Nobody listens");
    await session.look();
    expect(session.turns).toEqual([]);
    expect(session.store.size).toBe(0);
  });

  test("a link that can't be followed says why and changes nothing", async () => {
    expect(await session.hub("not a link")).toContain("isn't a link");
    expect(await session.hub("dtinth/hub#3")).toBe(
      "Not tied to dtinth/hub#3: gh: Not Found (HTTP 404)",
    );
    issue.refusal = "claw: no grant for dtinth/hub";
    expect(await session.hub(LINK)).toBe("Not tied to dtinth/hub#2: claw: no grant for dtinth/hub");
    expect(session.store.size).toBe(0);
  });
});

test("trouble on the way shows, loses nothing and ends by itself", async () => {
  await follow();
  issue.write("Through the storm");
  issue.refusal = "claw: the server didn't answer";
  await session.look();
  expect(session.status).toBe("Can't follow dtinth/hub#2: claw: the server didn't answer");
  expect(await session.hub()).toContain("the server didn't answer");
  expect(await session.answer("Hello")).toContain("isn't certain that this was posted");

  issue.refusal = null;
  await session.look();
  expect(session.turns[0]).toContain("Through the storm");
  expect(session.status).toBeUndefined();
});

test("a link may be the short form, a pull request, or have the hub's host", () => {
  const thread = { repo: "dtinth/hub", number: 2 };
  for (const link of [
    "dtinth/hub#2",
    LINK,
    `${LINK}#issuecomment-8116333770`,
    "https://github.com/dtinth/hub/pull/2/files",
    "https://hub.dt.in.th/dtinth/hub/issues/2",
  ]) {
    expect(readLink(link)).toEqual(thread);
  }
  for (const text of ["", "off", "dtinth/hub", "https://github.com/dtinth/hub", "a b/c#2"]) {
    expect(readLink(text)).toBeNull();
  }
});
