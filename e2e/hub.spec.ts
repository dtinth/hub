import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, test as base } from "@playwright/test";
import { FakeBox } from "../dev/fakeBox.ts";
import type { FakeIssue } from "../dev/fakeGitHub.ts";
import { FakeSession } from "../dev/fakeSession.ts";
import { FakeWorld } from "../dev/fakeWorld.ts";
import { register } from "../mod/hooks/register.ts";

const BOT = "dtinth-claw[bot]";
const CLOUD_SESSION = "session_01Aa2Bb3Cc4Dd5Ee6Ff7Gg8";
type Sample = ReturnType<FakeWorld["sample"]>;

const test = base.extend<{
  world: FakeWorld;
  sample: Sample;
  snap: (name: string) => Promise<void>;
}>({
  // Playwright reads the names in the first argument, so it has to be a pattern.
  // oxlint-disable-next-line no-empty-pattern
  world: async ({}, use) => {
    const world = await new FakeWorld().start();
    await use(world);
    await world.stop();
    expect(world.leaks(), "secrets in the logs or the database").toEqual([]);
  },
  sample: async ({ world }, use) => use(world.sample()),
  snap: async ({ page }, use, info) => {
    await use(async (name) => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `screenshots/${info.project.name}-${name}.png` });
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`)).toEqual([]);
    });
  },
});

const signIn = async (page: Page, world: FakeWorld, path = "/") => {
  await page.goto(world.url + path);
  await page.getByRole("link", { name: "Sign in with GitHub" }).click();
};
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 760;
const link = (issue: FakeIssue) =>
  `https://github.com/${issue.repo}/${issue.pull ? "pull" : "issues"}/${issue.number}`;

async function addChannel(page: Page, issue: FakeIssue, name = "") {
  await page.getByRole("link", { name: "New", exact: true }).click();
  await page.getByLabel("GitHub issue or pull request").fill(link(issue));
  if (name) await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Create channel" }).click();
  await expect(page.getByRole("heading", { name: name || issue.title, level: 1 })).toBeVisible();
}
/** On a phone, a channel covers the list. */
async function backToList(page: Page) {
  if (isPhone(page)) await page.getByRole("link", { name: "Channels" }).click();
}
const list = (page: Page) => page.getByRole("navigation", { name: "Channels" });
const box = (page: Page) => page.getByRole("textbox", { name: "Message" });
const myComments = (issue: FakeIssue) =>
  issue.comments.filter((comment) => comment.login === "dtinth").map((comment) => comment.body);

/** Makes a key on the page, and hides it there, because pictures end up in public. */
async function makeKey(page: Page, world: FakeWorld): Promise<void> {
  await page.getByRole("button", { name: "Make a key" }).click();
  const key = (await page.getByText(/^hub_/).textContent()) ?? "";
  world.connectorKey = key;
  world.keys.push(key);
  await page.evaluate(() => {
    for (const code of document.querySelectorAll("code")) {
      if (code.textContent?.startsWith("hub_")) code.textContent = `hub_${"x".repeat(43)}`;
    }
  });
}

/** What the session or the box says is a link with this path. */
async function openCode(page: Page, world: FakeWorld, code: string) {
  await page.goto(`${world.url}/pair/${code}`);
  await expect(page.getByText(code, { exact: true })).toBeVisible();
}

async function expectNoSidewaysScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(0);
}

test("sign in, make channels, answer an agent", async ({ page, world, sample, snap }) => {
  await page.goto(world.url);
  await expect(page.getByRole("link", { name: "Sign in with GitHub" })).toBeVisible();
  await snap("1-sign-in");
  await signIn(page, world);
  await expect(page.getByText("No channels yet.")).toBeVisible();
  await snap("2-empty");

  await addChannel(page, sample.looped, "ชื่อสายเต็ม");
  await expect(page.getByText("รับทราบ กำลังเริ่มจากรายชื่อสายทั้งหมดก่อน")).toBeVisible();
  await snap("3-thai");
  expect(await page.evaluate(() => document.fonts.check('16px "Thai Looped"', "ก"))).toBe(true);
  await backToList(page);
  await addChannel(page, sample.stream, "recorder package");
  await expect(page.getByText(/Posts to the private dtinth\/vxbeamer#152/)).toBeVisible();
  await backToList(page);
  await addChannel(page, sample.sidebar, "claw sidebar");
  await expect(page.locator(".turn")).toHaveText("Your turn");
  await expect(page.getByRole("table")).toBeInViewport();
  await expectNoSidewaysScroll(page);
  await snap("4-your-turn");

  await page.getByRole("button", { name: "As you recommend" }).click();
  await expect(box(page)).toHaveValue("As you recommend ");
  await box(page).pressSequentially("please.");
  await snap("5-writing");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".turn")).toHaveText("Agent's turn");
  await expect(page.locator(".pending")).toHaveCount(0);
  await expect(page.locator(".message").last()).toContainText("As you recommend please.");
  await expect(page.locator(".message").last()).toBeInViewport();
  expect(myComments(sample.sidebar)).toContain("As you recommend please.");
  await expect(page.getByRole("button", { name: "As you recommend" })).toHaveCount(0);

  await backToList(page);
  await expect(list(page).getByText("Silent for 9 hours")).toBeVisible();
  await snap("6-list");
  await expectNoSidewaysScroll(page);
});

test("an answer shows up by itself, and other activity stays folded", async ({
  page,
  world,
  sample,
  snap,
}) => {
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  // An open channel counts as read, so leave it.
  await page.goto(world.url);
  await expect(page.getByRole("status")).toHaveText("Live");

  // The page's own check runs once a minute, so only the signal can bring these in time.
  world.github.comment(sample.sidebar, BOT, "@dtinth It's live. Can you look?");
  world.github.comment(sample.noise, BOT, "Bumped 3 packages.");
  await expect(list(page).getByLabel("1 unread")).toBeVisible({ timeout: 10_000 });
  await expect(list(page).getByText("It's live. Can you look?")).toBeVisible();
  await expect(page.getByText("Update dependencies")).toBeHidden();
  await expect(page).toHaveTitle("(1) hub");

  await page.getByText("Other activity").click();
  await snap("7-other-activity");
  await page.getByText("Update dependencies").click();
  await page.getByRole("button", { name: "Create channel" }).click();
  await expect(page.locator(".message", { hasText: "Bumped 3 packages." })).toBeVisible();
  await expect(page.locator(".turn")).toHaveText("Agent's turn");
});

test("a long answer opens at its start, and its marked lines wrap under their text", async ({
  page,
  world,
  sample,
  snap,
}) => {
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  await page.goto(world.url);
  await expect(page.getByRole("status")).toHaveText("Live");
  const part = (mark: string) =>
    [
      `**■ Part ${mark}**`,
      `\u3000◆ **What:** a line that is long enough to wrap on a phone, on a tablet and beside a list of channels on a desktop as well`,
      `\u3000\u3000→ one step further in, and again long enough that it has to go on below its own first word somewhere`,
      `\u3000\u3000※ short`,
    ].join("\n");
  const answer = ["@dtinth Here is the plan.", ...["①", "②", "③", "④", "⑤", "⑥"].map(part)].join(
    "\n\n",
  );
  world.github.comment(sample.sidebar, BOT, answer);
  await expect(list(page).getByLabel("1 unread")).toBeVisible({ timeout: 10_000 });
  await list(page).getByText("claw sidebar").click();

  await expect(page.locator(".divider")).toBeInViewport();
  await expect(page.getByText("Here is the plan.").last()).toBeInViewport();
  await expect(page.getByRole("button", { name: "Latest" })).toBeVisible();
  const wrapped = page.locator(".message").last().locator(".hung", { hasText: "long enough" });
  const [lead, text] = await Promise.all([
    wrapped.first().locator(".lead").boundingBox(),
    wrapped.first().locator(".lead + span").boundingBox(),
  ]);
  if (!lead || !text) throw new Error("the line isn't shown");
  expect(text.x).toBeGreaterThanOrEqual(lead.x + lead.width - 1);
  await snap("11-long-answer");
  await page.getByRole("button", { name: "Latest" }).click();
  await expect(page.getByRole("button", { name: "Latest" })).toBeHidden();
  await expectNoSidewaysScroll(page);
});

test("a deploy of the hub loses nothing and doubles nothing", async ({
  page,
  world,
  sample,
  snap,
}) => {
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  await expect.poll(() => world.sockudo.subscribers("private-hub")).toBe(1);

  expect(await world.stopHub()).toBe(0);
  await box(page).fill("Sent while the hub was away");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Waiting for the hub")).toBeVisible();
  world.github.comment(sample.sidebar, BOT, "Written while the hub was away");
  await snap("8-hub-away");
  // Even a page that is opened again keeps the message.
  await world.startHub();
  await page.reload();

  const written = page.locator(".message", { hasText: "Written while the hub was away" });
  await expect(written).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".pending")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator(".message", { hasText: "Sent while the hub was away" })).toHaveCount(1);
  expect(myComments(sample.sidebar).filter((body) => body.startsWith("Sent while"))).toHaveLength(
    1,
  );
});

test("the live line outlasts a deploy, and mends itself after a failed start", async ({
  page,
  world,
  sample,
}) => {
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  await expect.poll(() => world.sockudo.subscribers("private-hub")).toBe(1);
  await world.stopHub();
  await world.startHub();
  expect(world.sockudo.subscribers("private-hub")).toBe(1);
  world.github.comment(sample.sidebar, BOT, "After the deploy");
  const answer = page.locator(".message", { hasText: "After the deploy" });
  await expect(answer).toBeVisible({ timeout: 10_000 });

  // This time the page connects while nobody can sign its subscription.
  await page.route("**/api/sockudo/auth", (route) => route.abort());
  await page.reload();
  await page.unroute("**/api/sockudo/auth", undefined);
  await box(page).fill("wake up");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => world.sockudo.subscribers("private-hub")).toBe(1);
});

test("a message that GitHub refuses stays, and can be sent again", async ({
  page,
  world,
  sample,
  snap,
}) => {
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  world.github.failNextComment = 403;
  await box(page).fill("Please go on");
  await box(page).press("ControlOrMeta+Enter");
  await expect(page.getByRole("alert")).toContainText("GitHub refused it");
  await expect(page.getByRole("button", { name: "Send again" })).toBeInViewport({ ratio: 1 });
  await snap("9-refused");
  await page.getByRole("button", { name: "Send again" }).click();
  await expect(page.locator(".pending")).toHaveCount(0);
  expect(myComments(sample.sidebar)).toContain("Please go on");
});

test("an address copied from GitHub opens its channel, and settings work", async ({
  page,
  world,
  sample,
  snap,
}) => {
  await signIn(page, world, "/dtinth/claw/issues/12");
  await expect(page.getByText("Make this a channel?")).toBeVisible();
  await page.getByRole("button", { name: "Create channel" }).click();
  await expect(page).toHaveURL(/\/c\//);
  await page.goto(`${world.url}/dtinth/claw/issues/12`);
  await expect(page).toHaveURL(/\/c\//);

  await page.getByRole("button", { name: "Channel settings" }).click();
  await page.getByLabel("Channel name").fill("sidebar");
  await snap("10-settings");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "sidebar", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.locator(".turn")).toHaveText("Done");
  world.github.comment(sample.sidebar, BOT, "@dtinth one more thing");
  await expect(page.locator(".turn")).toHaveText("Your turn", { timeout: 10_000 });

  await page.getByRole("button", { name: "Channel settings" }).click();
  await page.getByRole("button", { name: "Remove channel" }).click();
  await page.getByRole("button", { name: "Yes, remove it" }).click();
  await expect(page).toHaveURL(`${world.url}/`);
});

test("choose an agent, connect Claude, and see the agent wake up", async ({
  page,
  world,
  sample,
  snap,
}) => {
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  await page.getByRole("button", { name: "Choose an agent" }).click();
  const dialog = page.getByRole("dialog", { name: "Agent" });
  await expect(dialog.getByLabel("Its name")).toHaveValue("claw-12");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText(/^Pair with my hub as claw-12/)).toBeVisible();
  await snap("12-choose-agent");

  await dialog.getByRole("link", { name: "Connections" }).click();
  await makeKey(page, world);
  await expect(page.getByText(`${world.url}/mcp`)).toBeVisible();
  await snap("13-connect-claude");
  await expectNoSidewaysScroll(page);
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(/^hub_/)).toHaveCount(0);

  await world.tool("pair", { agent: "claw-12", place: "cloud", session: CLOUD_SESSION });
  if (isPhone(page)) await page.getByRole("link", { name: "Channels" }).click();
  await list(page).getByText("claw sidebar").click();
  await expect(page.getByRole("button", { name: "claw-12: in the cloud" })).toBeVisible();
  await box(page).fill("Newest first, please");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: /no box wakes cloud sessions yet/ })).toBeVisible();
  await snap("14-agent-called");
  expect(await world.tool("read", { agent: "claw-12" })).toContain("Newest first, please");
  // Only the signal can bring this in time.
  await expect(page.getByRole("button", { name: /looked in just now/ })).toBeVisible({
    timeout: 10_000,
  });

  await page.getByRole("button", { name: /^claw-12:/ }).click();
  await expect(dialog.getByText("This doesn't expire.")).toBeVisible();
  await snap("15-paired");
  await dialog.getByRole("button", { name: "Remove pairing" }).click();
  await dialog.getByRole("button", { name: "Yes, remove it" }).click();
  await expect(dialog.getByText(/^Pair with my hub as claw-12/)).toBeVisible();
});

test("a box wakes the agent as soon as I write, it answers, and the page says when it can't", async ({
  page,
  world,
  sample,
  snap,
}) => {
  const lab = new FakeBox();
  lab.claude.set({ cloud: { [CLOUD_SESSION]: "open" } });
  await signIn(page, world);
  await addChannel(page, sample.sidebar, "claw sidebar");
  await page.getByRole("button", { name: "Choose an agent" }).click();
  const dialog = page.getByRole("dialog", { name: "Agent" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("link", { name: "Connections" }).click();
  await makeKey(page, world);
  await page.getByRole("button", { name: "Done" }).click();
  await world.tool("pair", { agent: "claw-12", place: "cloud", session: CLOUD_SESSION });

  await page.getByRole("heading", { name: "Your boxes" }).scrollIntoViewIfNeeded();
  await snap("16-add-box");
  await expectNoSidewaysScroll(page);
  const approve = async (code: string) => {
    await openCode(page, world, code);
    await page.getByLabel("Name").fill("Home lab");
    await snap("20-approve-box");
    await page.getByRole("button", { name: "Add the box" }).click();
  };
  expect(await lab.setup(world.url, approve), lab.output).toBe(0);
  expect(lab.settingsMode()).toBe("600");
  const key = lab.key();
  world.keys.push(key);
  await expect(page.getByText("on, and wakes cloud sessions too")).toBeVisible({ timeout: 10_000 });
  lab.run();
  await expect.poll(() => world.sockudo.subscribers("private-hub-boxes")).toBe(1);

  await backToList(page);
  await list(page).getByText("claw sidebar").click();
  await box(page).fill("Newest first, please");
  await page.getByRole("button", { name: "Send" }).click();
  // Only the signal can wake it in time: the box asks by itself once a minute.
  await expect(page.getByRole("button", { name: /in the cloud, woken just now/ })).toBeVisible({
    timeout: 10_000,
  });
  await snap("17-woken");
  expect(lab.claude.heard()).toEqual([
    { session: CLOUD_SESSION, text: expect.stringContaining("Newest first, please") as unknown },
  ]);
  const news = await world.tool("read", { agent: "claw-12" });
  expect(news).toContain("Newest first, please");
  const channel = news.match(/Channel ([\w-]+)\./)?.[1];
  const text = "@dtinth Done: newest first. Shall I merge it?";
  expect(await world.tool("answer", { agent: "claw-12", channel, text })).toContain("Posted on");
  await expect(page.getByRole("article").getByText("Done: newest first.")).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.locator(".turn")).toHaveText("Your turn");
  await snap("19-answered");
  expect(sample.sidebar.comments.at(-1)).toMatchObject({ login: BOT, body: text });

  expect(await lab.stop()).toBe(0);
  lab.claude.set({ signedIn: false });
  lab.run();
  await box(page).fill("Are you there?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: /Home lab is signed out of Claude/ })).toBeVisible({
    timeout: 10_000,
  });
  await backToList(page);
  await expect(list(page).getByText("Home lab: signed out of Claude")).toBeVisible();
  await snap("18-signed-out");
  expect(lab.claude.heard()).toHaveLength(1);
  await lab.stop();
  expect(lab.output).not.toContain(key);
});

test("a session on my computer pairs with a code, hears me at once, and answers", async ({
  page,
  world,
  sample,
  snap,
}) => {
  const session = new FakeSession({
    register,
    id: "0f9a1c2e-1111-4222-8333-abcdefabcdef",
    hub: world.url,
    request: (path, init) => fetch(world.url + path, init),
  });
  await session.start();
  session.live();
  await signIn(page, world, "/connections");
  await expect(page.getByRole("heading", { name: "Sessions on your computers" })).toBeVisible();
  await snap("21-install-mod");
  await backToList(page);
  await addChannel(page, sample.sidebar, "claw sidebar");

  const code = (await session.hub()).match(/\/pair\/(\w+)/)![1]!;
  await page.goto(`${world.url}/pair`);
  await page.getByLabel("Code").fill("AAA-AAA");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText(/^Nothing waits with that code/)).toBeVisible();
  await snap("22-enter-code");
  await page.getByLabel("Code").fill(code.toLowerCase());
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("/home/dtinth/w/hub")).toBeVisible();
  await page.getByRole("combobox", { name: /^Channel/ }).selectOption("claw sidebar");
  await expect(page.getByLabel("The session's name in the hub")).toHaveValue("claw-12");
  await snap("23-approve-session");
  await expectNoSidewaysScroll(page);
  await page.getByRole("button", { name: "Pair", exact: true }).click();

  await expect(page.getByRole("button", { name: "claw-12: on homelab, listening" })).toBeVisible({
    timeout: 10_000,
  });
  await expect.poll(() => session.log.at(-1)).toContain("this session is claw-12");
  await box(page).fill("Newest first, please");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => session.turns.at(-1)).toMatch(/\nNewest first, please$/);
  await expect(page.getByRole("button", { name: /on homelab, woken just now/ })).toBeVisible({
    timeout: 10_000,
  });
  const channel = session.turns[0]!.match(/Channel ([\w-]+)\./)?.[1];
  const text = "@dtinth Done: newest first. Shall I merge it?";
  expect(await session.tool("answer", { channel, text })).toContain("Posted on");
  await expect(page.getByRole("article").getByText("Done: newest first.")).toBeVisible({
    timeout: 10_000,
  });
  await snap("24-session-answered");
  expect(sample.sidebar.comments.at(-1)).toMatchObject({ login: BOT, body: text });
  const [kept] = session.store.values() as Iterable<{ token: string }>;
  world.keys.push(kept!.token);
  session.stop();
});

test("a dev-null.sh thread is a channel, and I answer on the site", async ({
  page,
  world,
  sample,
  snap,
}) => {
  const root = world.sampleThread();
  await signIn(page, world);
  await addChannel(page, sample.sidebar);
  await backToList(page);
  await page.getByRole("link", { name: "New", exact: true }).click();
  await page.getByLabel("GitHub issue or pull request").fill(root.id);
  await page.getByLabel("Name").fill("Offline map");
  await page.getByRole("button", { name: "Create channel" }).click();
  await expect(page.getByRole("heading", { name: "Offline map", level: 1 })).toBeVisible();
  await expect(page.getByRole("article").getByText("it updates by itself")).toBeVisible();
  await expect(box(page)).toHaveCount(0);
  const answer = world.bridge.commits.at(-1)!;
  await expect(page.getByRole("link", { name: "Answer on dev-null.sh" })).toHaveAttribute(
    "href",
    `https://dev-null.sh/@dtinth-bot/commits/${answer.id}`,
  );

  const turn = page.locator(".channel-title .turn");
  await expect(turn).toHaveText("Your turn");

  // What I post on the site shows up here by itself, and hands the turn to the agent.
  world.bridge.say(answer, "dtinth", "Yes please, and tell me the size after");
  await expect(page.getByRole("article").getByText("tell me the size after")).toBeVisible();
  await expect(turn).toHaveText("Agent's turn");
  await expectNoSidewaysScroll(page);
  await snap("25-dev-null");
});

test("a hostile comment can't run anything", async ({ page, world, sample }) => {
  await signIn(page, world);
  const attack = [
    '<img src="x" onerror="window.hacked = 1">',
    "<script>window.hacked = 2</script>",
    "<svg><animate onbegin=window.hacked=3 attributeName=x dur=1s>",
    "[link](javascript:window.hacked=4)",
    "<b>still here</b>",
  ].join("\n\n");
  world.github.comment(sample.sidebar, "stranger", attack, { quiet: true });
  await addChannel(page, sample.sidebar, "claw sidebar");
  await expect(page.getByText("still here", { exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as { hacked?: number }).hacked)).toBeUndefined();
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0);
});
