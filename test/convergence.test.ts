/**
 * Events can come twice, late, in any order, or not at all, and the hub can restart at any moment.
 * Instead of picking examples, these tests let fast-check make up afternoons and look for one where
 * the hub ends up telling a different story from GitHub.
 */
import * as fc from "fast-check";
import { expect, test } from "vite-plus/test";
import type { FakeEvent, FakeIssue } from "../dev/fakeGitHub.ts";
import { readEvent } from "../src/server/github.ts";
import { mentions } from "../src/shared/text.ts";
import { testConfig, World } from "./world.ts";

const BOT = "dtinth-claw[bot]";
const LINK = "https://github.com/dtinth/claw/issues/5";
const AUTHORS = ["dtinth", BOT, "stranger"] as const;
const BODIES = ["ok", "@dtinth done", "go on", "@dtinth which one?"] as const;

const author = fc.constantFrom(...AUTHORS);
const body = fc.constantFrom(...BODIES);
const which = fc.nat(20);
const step = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constant("comment"), author, body }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("edit"), which, body }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("delete"), which }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant("send"), body }) },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("send badly"),
      body,
      failure: fc.constantFrom("lost_answer" as const, "no_answer" as const, 422),
    }),
  },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("stop after posting"), body }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant("deliver"), which, again: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("lose an event"), which }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("restart") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("catch up") }) },
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

class Afternoon {
  readonly world = new World();
  readonly issue: FakeIssue;
  /** Forwarded by claw, not yet taken by the hub. */
  readonly #waiting: FakeEvent[] = [];
  id = "";
  sent = 0;

  constructor() {
    this.issue = this.world.github.addIssue({ repo: "dtinth/claw", number: 5, body: "Start" });
    this.world.github.onEvent = (event) => void this.#waiting.push(event);
  }

  async begin(): Promise<void> {
    this.world.tick();
    this.id = await this.world.bind(LINK);
  }

  async take(next: Step): Promise<void> {
    const { world, issue } = this;
    world.tick(5);
    const pick = <T>(items: T[], index: number) => items[index % Math.max(1, items.length)];
    if (next.do === "comment" && "author" in next) {
      world.github.comment(issue, next.author, next.body);
    } else if (next.do === "edit" && "which" in next && "body" in next) {
      const comment = pick(issue.comments, next.which);
      if (comment) world.github.edit(issue, comment, next.body);
    } else if (next.do === "delete" && "which" in next) {
      const comment = pick(issue.comments, next.which);
      if (comment) world.github.delete(issue, comment);
    } else if (next.do === "send" && "body" in next) {
      this.sent += 1;
      await world.send(this.id, next.body);
    } else if (next.do === "send badly" && "failure" in next) {
      world.github.failNextComment = next.failure;
      await world.send(this.id, next.body);
      if (next.failure === "lost_answer") this.sent += 1;
    } else if (next.do === "stop after posting" && "body" in next) {
      const message = crypto.randomUUID();
      world.store.enqueue(this.id, message, next.body);
      world.store.startSending(message);
      world.github.comment(issue, "dtinth", next.body);
      this.sent += 1;
      world.start();
    } else if (next.do === "deliver" && "again" in next) {
      const event = pick(this.#waiting, next.which);
      if (!event) return;
      await world.deliver(event);
      if (!next.again) this.#waiting.splice(this.#waiting.indexOf(event), 1);
    } else if (next.do === "lose an event" && "which" in next) {
      this.#waiting.splice(next.which % Math.max(1, this.#waiting.length), 1);
    } else if (next.do === "restart") {
      world.start();
    } else if (next.do === "catch up") {
      await world.call("POST", `/channels/${this.id}/sync`);
    }
    await world.settle();
  }

  /** Everything still on its way arrives, and the page reads the whole issue once more. */
  async end(): Promise<void> {
    this.world.tick(600);
    for (const event of this.#waiting.splice(0)) await this.world.deliver(event);
    await this.world.call("POST", `/channels/${this.id}/sync?whole=1`);
  }
}

test("whatever happens on the way, the hub ends up showing what GitHub shows", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
      const afternoon = new Afternoon();
      await afternoon.begin();
      for (const next of steps) await afternoon.take(next);
      await afternoon.end();
      const view = await afternoon.world.channel(afternoon.id);
      const shown = view.messages.filter((message) => !message.deleted);
      expect(shown.map(({ author: name, body: text }) => [name, text])).toEqual([
        ["dtinth", "Start"],
        ...afternoon.issue.comments.map((comment) => [comment.login, comment.body]),
      ]);
      expect(view.outbox.filter((message) => message.state === "sending")).toEqual([]);
    }),
    { numRuns: 300 },
  );
}, 60_000);

test("the hub never posts a message twice by itself", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
      const afternoon = new Afternoon();
      const posts = () =>
        afternoon.world.github.requests.filter((line) => line.startsWith("POST /repos/")).length;
      await afternoon.begin();
      for (const next of steps) {
        const before = posts();
        await afternoon.take(next);
        expect(posts() - before).toBeLessThanOrEqual(next.do.startsWith("send") ? 1 : 0);
      }
    }),
    { numRuns: 200 },
  );
}, 60_000);

test("one message of mine calls the agent once, in whatever order and however often it arrives", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.record({ author, body }), { minLength: 1, maxLength: 8 }),
      fc.array(fc.nat(7), { maxLength: 20 }),
      async (comments, extra) => {
        const { world, events } = await afterwards(comments);
        const order = [...extra.map((n) => n % events.length), ...events.keys()];
        const calls = comments.map(() => 0);
        for (const index of order) {
          const event = events[index]!;
          const news = readEvent(testConfig, event.name, JSON.parse(event.body));
          if (news?.type !== "message") throw new Error("That should be a message.");
          const { callsAgent } = world.store.receive(news.thread, news.message, news.occasion);
          if (callsAgent) calls[index]! += 1;
        }
        expect(calls).toEqual(comments.map((comment) => (comment.author === "dtinth" ? 1 : 0)));
      },
    ),
    { numRuns: 200 },
  );
}, 60_000);

test("whose turn it is doesn't depend on the order in which events arrive", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.record({ author, body }), { minLength: 1, maxLength: 8 }).chain((comments) =>
        fc.tuple(
          fc.constant(comments),
          fc.shuffledSubarray([...comments.keys()], {
            minLength: comments.length,
            maxLength: comments.length,
          }),
        ),
      ),
      async ([comments, order]) => {
        const { world, events, id } = await afterwards(comments);
        for (const index of order) await world.deliver(events[index]!);
        const last = comments.findLast(
          (comment) =>
            comment.author === "dtinth" ||
            (comment.author === BOT && mentions(comment.body, "dtinth")),
        );
        // The issue itself is mine, so without any word that counts it is the agent's turn.
        const expected = last?.author === BOT ? "me" : "agent";
        expect((await world.channel(id)).channel.turn).toBe(expected);
      },
    ),
    { numRuns: 200 },
  );
}, 60_000);

/** A bound channel, and the events of comments that the hub hasn't heard about. */
async function afterwards(comments: { author: string; body: string }[]) {
  const world = new World();
  const issue = world.github.addIssue({ repo: "dtinth/claw", number: 5 });
  world.tick();
  const id = await world.bind(LINK);
  for (const comment of comments) {
    world.tick();
    world.github.comment(issue, comment.author, comment.body);
  }
  return { world, id, events: world.github.events.splice(0) };
}
