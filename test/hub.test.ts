import { beforeEach, describe, expect, test } from "vite-plus/test";
import type { FakeIssue } from "../dev/fakeGitHub.ts";
import { World } from "./world.ts";

const LINK = "https://github.com/dtinth/claw/issues/5";
const BOT = "dtinth-claw[bot]";

let world: World;
let issue: FakeIssue;

beforeEach(() => {
  world = new World();
  issue = world.github.addIssue({ repo: "dtinth/claw", number: 5, title: "Sidebar is noisy" });
  world.tick();
});

const bodies = async (id: string) => (await world.channel(id)).messages.map((m) => m.body);

describe("binding a channel", () => {
  test("copies the whole issue, already read", async () => {
    issue.body = "It overwhelms me";
    world.github.comment(issue, BOT, "I'm on it");
    world.tick();
    world.github.comment(issue, BOT, "@dtinth ready");
    const id = await world.bind(LINK);
    const view = await world.channel(id);
    expect(view.messages.map((m) => [m.authorKind, m.body])).toEqual([
      ["me", "It overwhelms me"],
      ["agent", "I'm on it"],
      ["agent", "@dtinth ready"],
    ]);
    expect(view.channel).toMatchObject({ name: "Sidebar is noisy", turn: "me", unread: 0 });
  });

  test("the same issue gets one channel, whatever the link looks like", async () => {
    const first = await world.bind(LINK, "claw");
    const again = await world.call("POST", "/channels", { link: "DTINTH/claw#5" });
    expect(await again.json()).toEqual({ id: first, created: false });
  });

  test("an issue that GitHub can't show leaves no channel behind", async () => {
    const answer = await world.call("POST", "/channels", { link: "dtinth/secret#1" });
    expect(answer.status).toBe(404);
    expect((await world.state()).channels).toEqual([]);
  });

  test("reads every page of a long issue", async () => {
    for (let i = 0; i < 230; i++) world.github.comment(issue, BOT, `note ${i}`, { quiet: true });
    const view = await world.channel(await world.bind(LINK));
    expect(view.messages).toHaveLength(231);
  });
});

describe("events from claw", () => {
  test("an event with a wrong signature changes nothing", async () => {
    const id = await world.bind(LINK);
    world.github.comment(issue, BOT, "hello");
    expect(await world.deliver(world.github.events[0]!, "wrong".repeat(8))).toMatch(/^401|error/);
    expect(await bodies(id)).toEqual([""]);
  });

  test("the same event twice is one message and one signal", async () => {
    const id = await world.bind(LINK);
    world.github.comment(issue, BOT, "hello");
    const event = world.github.events[0]!;
    const before = world.signals;
    expect(await world.deliver(event)).toBe("new");
    expect(await world.deliver(event)).toBe("duplicate");
    expect(await bodies(id)).toEqual(["", "hello"]);
    expect(world.signals).toBe(before + 1);
  });

  test("an old event after a newer one keeps the newer text", async () => {
    const id = await world.bind(LINK);
    const comment = world.github.comment(issue, BOT, "one");
    world.tick();
    world.github.edit(issue, comment, "two");
    world.tick();
    world.github.edit(issue, comment, "three");
    const [created, two, three] = world.github.events.splice(0);
    expect(await world.deliver(three!)).toBe("new");
    expect(await world.deliver(created!)).toBe("stale");
    expect(await world.deliver(two!)).toBe("stale");
    expect(await bodies(id)).toEqual(["", "three"]);
  });

  test("an edit within the same second still counts, and the first text can't come back", async () => {
    const id = await world.bind(LINK);
    const comment = world.github.comment(issue, BOT, "one");
    world.github.edit(issue, comment, "two");
    const [created, edited] = world.github.events.splice(0);
    expect(await world.deliver(created!)).toBe("new");
    expect(await world.deliver(edited!)).toBe("updated");
    expect(await world.deliver(created!)).toBe("stale");
    expect(await bodies(id)).toEqual(["", "two"]);
  });

  test("a deleted comment stays deleted, even if its first event comes last", async () => {
    const id = await world.bind(LINK);
    const comment = world.github.comment(issue, BOT, "oops, a secret");
    world.tick();
    world.github.delete(issue, comment);
    const [created, deleted] = world.github.events.splice(0);
    expect(await world.deliver(deleted!)).toBe("updated");
    expect(await world.deliver(created!)).toBe("stale");
    const view = await world.channel(id);
    expect(view.messages[1]).toMatchObject({ deleted: true, body: "" });
    expect(view.channel.unread).toBe(0);
  });

  test("a late edit of a deleted comment is taken without bringing it back", async () => {
    const id = await world.bind(LINK);
    const comment = world.github.comment(issue, BOT, "one");
    world.tick();
    world.github.edit(issue, comment, "a secret");
    world.github.delete(issue, comment);
    const [, edited, deleted] = world.github.events.splice(0);
    await world.deliver(deleted!);
    expect(await world.deliver(edited!)).toBe("stale");
    expect((await world.channel(id)).messages[1]).toMatchObject({ deleted: true, body: "" });
  });

  test("closing the issue shows on the channel, and older news can't open it again", async () => {
    const id = await world.bind(LINK);
    world.github.comment(issue, BOT, "bye");
    world.tick();
    world.github.close(issue);
    const [comment, closed] = world.github.events.splice(0);
    await world.deliver(closed!);
    await world.deliver(comment!);
    expect((await world.channel(id)).channel.thread.state).toBe("closed");
  });

  test("an issue without a channel only shows under other activity", async () => {
    await world.bind(LINK);
    const noise = world.github.addIssue({ repo: "bemusic/bemuse", number: 844, title: "Noise" });
    world.github.comment(noise, BOT, "**Bumped** a package");
    expect(await world.deliverAll()).toEqual(["no_channel"]);
    const state = await world.state();
    expect(state.channels).toHaveLength(1);
    expect(state.other).toMatchObject([
      { repo: "bemusic/bemuse", number: 844, lastAuthor: BOT, lastExcerpt: "Bumped a package" },
    ]);
  });

  test("events that the hub has no use for are taken and ignored", async () => {
    expect(await world.deliver({ name: "ping", body: '{"zen":"Keep it calm"}' })).toBe("ignored");
    expect(await world.deliver({ name: "push", body: '{"repository":{}}' })).toBe("ignored");
  });
});

describe("whose turn it is", () => {
  let id: string;
  const turn = async () => (await world.channel(id)).channel.turn;
  const say = async (login: string, body: string, app?: string) => {
    world.tick();
    const comment = world.github.comment(issue, login, body, app ? { app } : {});
    await world.deliverAll();
    return comment;
  };
  beforeEach(async () => {
    id = await world.bind(LINK);
  });

  test("my comment hands it to the agent, and only a tag hands it back", async () => {
    await say("dtinth", "please fix");
    expect(await turn()).toBe("agent");
    await say(BOT, "starting now");
    expect(await turn()).toBe("agent");
    await say(BOT, "`@dtinth` is how I'd call you");
    expect(await turn()).toBe("agent");
    await say(BOT, "@dtinth done");
    expect(await turn()).toBe("me");
    await say(BOT, "one more note");
    expect(await turn()).toBe("me");
  });

  test("a stranger changes nothing, even with a tag", async () => {
    await say(BOT, "@dtinth done");
    await say("stranger", "@dtinth any news? @dtinth-claw do it");
    expect(await turn()).toBe("me");
    expect((await world.channel(id)).messages.at(-1)?.authorKind).toBe("other");
  });

  test("a comment in my name through Claude's own app counts as an agent's", async () => {
    await say(BOT, "@dtinth done");
    await say("dtinth", "Working on it", "claude");
    expect(await turn()).toBe("me");
    await say("dtinth", "go on", "dtinth-claw");
    expect(await turn()).toBe("agent");
  });

  test("a late event doesn't undo a newer turn", async () => {
    world.github.comment(issue, "dtinth", "question");
    world.tick();
    world.github.comment(issue, BOT, "@dtinth answer");
    const [question, answer] = world.github.events.splice(0);
    await world.deliver(answer!);
    await world.deliver(question!);
    expect(await turn()).toBe("me");
  });

  test("my own edit calls the agent, somebody else's edit of my words doesn't", async () => {
    const comment = await say("dtinth", "do A");
    await say(BOT, "@dtinth did A");
    world.tick();
    world.github.edit(issue, comment, "do evil", "maintainer");
    await world.deliverAll();
    expect(await turn()).toBe("me");
    expect((await world.channel(id)).messages[1]).toMatchObject({ editedBy: "maintainer" });
    world.tick();
    world.github.edit(issue, comment, "do B");
    await world.deliverAll();
    expect(await turn()).toBe("agent");
    expect((await world.channel(id)).messages[1]).toMatchObject({ edited: true, editedBy: null });
  });

  test("an agent that adds a tag while editing hands it over", async () => {
    await say("dtinth", "go");
    const comment = await say(BOT, "working");
    world.tick();
    world.github.edit(issue, comment, "@dtinth finished");
    await world.deliverAll();
    expect(await turn()).toBe("me");
  });

  test("done goes quiet until an agent or I write again", async () => {
    await say(BOT, "@dtinth done");
    await world.call("PATCH", `/channels/${id}`, { status: "done" });
    expect((await world.channel(id)).channel).toMatchObject({ status: "done", turn: null });
    await say("stranger", "thanks!");
    expect((await world.channel(id)).channel.status).toBe("done");
    await say(BOT, "@dtinth it broke again");
    expect((await world.channel(id)).channel).toMatchObject({ status: "open", turn: "me" });
  });
});

describe("sending", () => {
  let id: string;
  beforeEach(async () => {
    id = await world.bind(LINK);
    world.tick();
    world.github.comment(issue, BOT, "@dtinth A or B?");
    await world.deliverAll();
    world.tick();
  });
  const comments = () => issue.comments.filter((c) => c.login === "dtinth").map((c) => c.body);

  test("posts as me, hands the turn over, and its own event changes nothing", async () => {
    await world.send(id, "A, please\n\n");
    expect(comments()).toEqual(["A, please"]);
    expect(await world.deliverAll()).toEqual(["duplicate"]);
    const view = await world.channel(id);
    expect(view.outbox).toEqual([]);
    expect(view.messages.at(-1)).toMatchObject({ body: "A, please", authorKind: "me" });
    expect(view.channel).toMatchObject({ turn: "agent", unread: 1, unsent: 0 });
  });

  test("the answer goes out before GitHub is asked", async () => {
    const response = await world.call("POST", `/channels/${id}/messages`, {
      id: "message-1",
      body: "A",
    });
    expect(response.status).toBe(202);
    const view = (await response.json()) as { outbox: unknown[]; channel: { turn: string } };
    expect(view.outbox).toMatchObject([{ id: "message-1", body: "A" }]);
    expect(view.channel.turn).toBe("agent");
    await world.settle();
  });

  test("the same message sent twice by the page is posted once", async () => {
    await world.send(id, "A", "message-1");
    await world.send(id, "A", "message-1");
    expect(comments()).toEqual(["A"]);
    const other = await world.call("POST", `/channels/${id}/messages`, {
      id: "message-1",
      body: "B",
    });
    expect(other.status).toBe(409);
  });

  test("messages reach GitHub in the order they were written", async () => {
    let release = () => {};
    world.github.holdNextComment = new Promise((resolve) => (release = resolve));
    for (const body of ["one", "two", "three"]) {
      // The page waits for the hub's answer, not for GitHub's.
      await world.call("POST", `/channels/${id}/messages`, { id: `message-${body}`, body });
    }
    await world.settle();
    release();
    await world.settle();
    expect(comments()).toEqual(["one", "two", "three"]);
  });

  test("the event can arrive before GitHub's answer does", async () => {
    let change = "";
    const pending: Promise<void>[] = [];
    world.github.onEvent = (event) => {
      pending.push(world.deliver(event).then((result) => void (change = result)));
    };
    await world.send(id, "A");
    await Promise.all(pending);
    expect(["own", "duplicate"]).toContain(change);
    const view = await world.channel(id);
    expect(view.messages.filter((m) => m.body === "A")).toHaveLength(1);
    expect(view.outbox).toEqual([]);
  });

  test("a lost answer is cleared up by looking at the issue", async () => {
    world.github.failNextComment = "lost_answer";
    await world.send(id, "A");
    const view = await world.channel(id);
    expect(view.outbox).toEqual([]);
    expect(view.messages.at(-1)?.body).toBe("A");
    expect(comments()).toEqual(["A"]);
  });

  test("a message that never arrived stays unsure and is never sent again by itself", async () => {
    world.github.failNextComment = "no_answer";
    const message = await world.send(id, "A");
    expect((await world.channel(id)).outbox).toMatchObject([{ state: "unsure", body: "A" }]);
    await world.call("POST", "/catch-up");
    expect(comments()).toEqual([]);
    await world.call("POST", `/outbox/${message}/retry`);
    await world.settle();
    expect(comments()).toEqual(["A"]);
    expect((await world.channel(id)).outbox).toEqual([]);
  });

  test("sending again looks first, so a comment that showed up late isn't doubled", async () => {
    world.github.failNextComment = "no_answer";
    const message = await world.send(id, "A");
    world.github.comment(issue, "dtinth", "A", { quiet: true });
    await world.call("POST", `/outbox/${message}/retry`);
    await world.settle();
    expect(comments()).toEqual(["A"]);
    expect((await world.channel(id)).outbox).toEqual([]);
  });

  test("an earlier comment with the same words doesn't stand in for a lost one", async () => {
    await world.send(id, "ok");
    world.github.failNextComment = "no_answer";
    const lost = await world.send(id, "ok");
    expect((await world.channel(id)).outbox).toMatchObject([{ id: lost, state: "unsure" }]);
  });

  test("when an event is matched to the wrong one of two equal messages, the answer corrects it", async () => {
    world.github.failNextComment = "no_answer";
    const lost = await world.send(id, "ok");
    const second = crypto.randomUUID();
    world.store.enqueue(id, second, "ok");
    world.store.startSending(second);
    const comment = world.github.comment(issue, "dtinth", "ok");
    expect(await world.deliverAll()).toEqual(["own"]);
    expect(world.store.outboxRow(lost)?.state).toBe("sent");
    world.store.settle(second, {
      externalId: String(comment.id),
      author: "dtinth",
      authorKind: "me",
      body: "ok",
      url: "",
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
    });
    expect(world.store.outboxRow(lost)?.state).toBe("unsure");
    expect(world.store.outboxRow(second)?.state).toBe("sent");
  });

  test("a hub whose clock runs ahead doesn't miss that the agent answered", async () => {
    world.github.clockBehindMs = 90_000;
    await world.send(id, "go on");
    world.tick(20);
    world.github.comment(issue, BOT, "@dtinth done");
    await world.deliverAll();
    expect((await world.channel(id)).channel.turn).toBe("me");
  });

  test("a refusal keeps the text, says why, and can be dropped", async () => {
    world.github.failNextComment = 422;
    const message = await world.send(id, "A");
    expect((await world.channel(id)).outbox).toMatchObject([
      { state: "failed", error: "GitHub refused it: Validation Failed" },
    ]);
    expect((await world.call("DELETE", `/outbox/${message}`)).status).toBe(200);
    expect((await world.channel(id)).outbox).toEqual([]);
  });

  test("a sign-in that GitHub no longer takes keeps the text", async () => {
    world.github.token = "gho_changed";
    await world.send(id, "A");
    expect((await world.channel(id)).outbox).toMatchObject([
      { state: "failed", error: expect.stringContaining("Sign in again") },
    ]);
    const answer = await world.call("POST", `/channels/${id}/sync`);
    expect(answer.status).toBe(401);
    expect(await answer.json()).toMatchObject({ code: "sign_in" });
  });

  describe("when the hub restarts", () => {
    /** The hub stops after GitHub took the comment, before it noted the comment's ID. */
    const stopAfterPosting = (body: string) => {
      const message = crypto.randomUUID();
      world.store.enqueue(id, message, body);
      world.store.startSending(message);
      world.github.comment(issue, "dtinth", body);
      world.start();
      return message;
    };

    test("its own comment coming back is recognized and doesn't call the agent again", async () => {
      stopAfterPosting("A");
      expect((await world.channel(id)).outbox).toMatchObject([{ state: "unsure" }]);
      world.tick(90);
      const [event] = world.github.events.splice(0);
      expect(await world.deliver(event!)).toBe("own");
      expect(await world.deliver(event!)).toBe("duplicate");
      const view = await world.channel(id);
      expect(view.outbox).toEqual([]);
      expect(view.messages.filter((m) => m.body === "A")).toHaveLength(1);
    });

    test("nor does it hand the turn back after the agent has answered", async () => {
      stopAfterPosting("A");
      world.tick(30);
      world.github.comment(issue, BOT, "@dtinth done");
      const [mine, answer] = world.github.events.splice(0);
      await world.deliver(answer!);
      await world.deliver(mine!);
      expect((await world.channel(id)).channel.turn).toBe("me");
    });

    test("catching up recognizes it too, when the event never comes", async () => {
      stopAfterPosting("A");
      world.github.events.length = 0;
      await world.call("POST", `/channels/${id}/sync`);
      const view = await world.channel(id);
      expect(view.outbox).toEqual([]);
      expect(view.messages.filter((m) => m.body === "A")).toHaveLength(1);
    });

    test("a different comment of mine is still a new one", async () => {
      stopAfterPosting("A");
      world.github.comment(issue, "dtinth", "B");
      expect(await world.deliverAll()).toEqual(["own", "new"]);
    });

    test("an older comment with the same words isn't taken for it", async () => {
      const old = world.github.comment(issue, "dtinth", "ok");
      const [event] = world.github.events.splice(0);
      world.tick(3600);
      const message = crypto.randomUUID();
      world.store.enqueue(id, message, "ok");
      world.store.startSending(message);
      world.start();
      expect(await world.deliver(event!)).toBe("new");
      expect(world.store.outboxRow(message)).toMatchObject({ state: "unsure" });
      expect(old.body).toBe("ok");
    });

    test("a message that was saved but never tried goes out when I open the page", async () => {
      world.store.enqueue(id, "message-1", "A");
      world.start();
      await world.call("POST", "/catch-up");
      await world.settle();
      expect(comments()).toEqual(["A"]);
    });
  });
});

describe("catching up", () => {
  test("finds what claw couldn't deliver, once", async () => {
    const id = await world.bind(LINK);
    world.tick(600);
    world.github.comment(issue, BOT, "@dtinth while you were away", { quiet: true });
    await world.call("POST", "/catch-up");
    expect((await world.channel(id)).channel).toMatchObject({ turn: "me", unread: 1 });
    await world.call("POST", `/channels/${id}/sync`);
    expect(await bodies(id)).toEqual(["", "@dtinth while you were away"]);
  });

  test("leaves alone what it looked at a moment ago", async () => {
    await world.bind(LINK);
    world.github.requests = [];
    await world.call("POST", "/catch-up");
    expect(world.github.requests).toEqual([]);
  });

  test("reading everything again notices a deleted comment", async () => {
    const comment = world.github.comment(issue, BOT, "gone soon");
    const id = await world.bind(LINK);
    world.tick(600);
    world.github.delete(issue, comment, { quiet: true });
    await world.call("POST", `/channels/${id}/sync?whole=1`);
    expect((await world.channel(id)).messages.at(-1)?.deleted).toBe(true);
  });

  test("a fetch that started before an edit doesn't bring the old text back", async () => {
    const id = await world.bind(LINK);
    const comment = world.github.comment(issue, BOT, "old");
    await world.deliverAll();
    const { thread, message } = snapshot();
    world.tick();
    world.github.edit(issue, comment, "new");
    await world.deliverAll();
    world.store.receive(thread, message, { type: "fetched" });
    expect(await bodies(id)).toEqual(["", "new"]);

    function snapshot() {
      return {
        thread: {
          source: "github" as const,
          repo: issue.repo,
          number: issue.number,
          kind: "issue" as const,
          title: issue.title,
          url: "",
          state: "open" as const,
          private: false,
          updatedAt: issue.updatedAt,
        },
        message: {
          externalId: String(comment.id),
          author: BOT,
          authorKind: "agent" as const,
          body: "old",
          url: "",
          createdAt: comment.createdAt,
          updatedAt: comment.updatedAt,
        },
      };
    }
  });
});

describe("channels", () => {
  test("reading clears the count, renaming keeps the issue, removing forgets the copy", async () => {
    const id = await world.bind(LINK);
    world.tick();
    world.github.comment(issue, BOT, "news");
    await world.deliverAll();
    const view = await world.channel(id);
    expect(view.channel.unread).toBe(1);
    await world.call("POST", `/channels/${id}/read`, { upTo: view.messages.at(-1)!.id });
    await world.call("PATCH", `/channels/${id}`, { name: "  claw   sidebar " });
    expect((await world.channel(id)).channel).toMatchObject({ unread: 0, name: "claw sidebar" });
    await world.call("DELETE", `/channels/${id}`);
    expect((await world.call("GET", `/channels/${id}`)).status).toBe(404);
    expect((await world.state()).other).toHaveLength(1);
    expect(await bodies(await world.bind(LINK))).toEqual(["", "news"]);
  });
});

test("an agent's message through the outbox moves the turn once and is recognized on its way back", async () => {
  const id = await world.bind(LINK);
  await world.send(id, "go");
  world.tick();
  world.store.enqueue(id, "answer-1", "@dtinth done", { kind: "agent", name: "sidebar" });
  expect((await world.channel(id)).channel.turn).toBe("agent");
  world.store.startSending("answer-1");
  world.github.comment(issue, BOT, "@dtinth done");
  expect(await world.deliverAll()).toEqual(["duplicate", "own"]);
  expect((await world.channel(id)).channel.turn).toBe("me");
  // Only this person's own messages go out with this person's sign-in.
  world.store.enqueue(id, "answer-2", "more", { kind: "agent", name: "sidebar" });
  await world.call("POST", "/catch-up");
  await world.settle();
  expect(world.store.outboxRow("answer-2")).toMatchObject({ state: "queued" });
});
