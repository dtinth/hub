/** The program on the boxes, with a stand-in for the `claude` command that runs for real. */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { FakeClaude } from "../dev/fakeClaude.ts";
import { FakeSockudo } from "../dev/fakeSockudo.ts";
import { Box } from "../src/box/box.ts";
import { type Claude, createClaude } from "../src/box/claude.ts";
import { createHub } from "../src/box/hub.ts";
import { createListener, type Listener } from "../src/box/listener.ts";
import { createRunner, plain, terminalCommand } from "../src/box/process.ts";
import {
  hubAddress,
  readSettings,
  serviceUnit,
  settingsPath,
  writeSettings,
} from "../src/box/settings.ts";
import type { BoxAnswer, BoxReport, Call, Outcome } from "../src/shared/calls.ts";
import { loadConfig } from "../src/server/config.ts";
import { BOX_CHANNEL, createSignal, signSubscription } from "../src/server/sockudo.ts";
import { CLOUD_SESSION } from "./world.ts";

const SESSION = "0f9a1c2e-1111-4222-8333-abcdefabcdef";
const WORDS = 'The user wrote to you in the hub.\n\n/clear "it" $HOME `all`';
const call: Call = {
  id: "c1",
  agent: "claw-12",
  place: "cloud",
  session: CLOUD_SESSION,
  text: WORDS,
};
const here: Call = { ...call, place: "box", session: SESSION };

describe("waking a Claude session", () => {
  let fake: FakeClaude;
  let claude: Claude;
  const session = { id: SESSION, kind: "background", running: true, asking: false } as const;

  beforeEach(() => {
    fake = new FakeClaude();
    vi.stubEnv("FAKE_CLAUDE", fake.folder);
    const { run, runInTerminal } = createRunner(fake.command);
    claude = createClaude(run, runInTerminal, async () => {});
  });
  afterEach(() => void vi.unstubAllEnvs());

  test("a session in the cloud gets a message", async () => {
    fake.set({ cloud: { [CLOUD_SESSION]: "open" } });
    expect(await claude.wake(call)).toEqual({ result: "rung" });
    expect(fake.heard()).toEqual([{ session: CLOUD_SESSION, text: WORDS }]);
  });

  test("a session in the cloud that is gone or archived is given up", async () => {
    expect(await claude.wake(call)).toMatchObject({ result: "failed" });
    fake.set({ cloud: { [CLOUD_SESSION]: "archived" } });
    expect(await claude.wake(call)).toEqual({
      result: "failed",
      problem: `cloud session ${CLOUD_SESSION} is archived and cannot accept new messages`,
    });
  });

  test("a running session in the background gets its next turn, through a terminal", async () => {
    fake.set({ sessions: [session] });
    expect(await claude.wake(here)).toEqual({ result: "rung" });
    expect(fake.heard()).toEqual([{ session: SESSION, text: WORDS }]);
  });

  test("a stopped session goes on under the same ID", async () => {
    fake.set({ sessions: [{ ...session, running: false }] });
    expect(await claude.wake(here)).toEqual({ result: "rung" });
    expect(fake.heard()).toEqual([{ session: SESSION, text: WORDS }]);
    expect(fake.state.sessions).toMatchObject([{ id: SESSION, running: true }]);
  });

  test("a session that wasn't stopped after all gets the call itself, and its copy is stopped", async () => {
    // The list doesn't show it as running yet, or any more.
    fake.set({ sessions: [{ ...session, startsIn: 1 }] });
    expect(await claude.wake(here)).toEqual({ result: "rung" });
    const [original, copy] = fake.state.sessions;
    expect(original).toMatchObject({ id: SESSION, running: true });
    expect(copy).toMatchObject({ running: false });
    expect(fake.heard().at(-1)).toEqual({ session: SESSION, text: WORDS });
  });

  test("a session that is still stopping gets the call later, and no copy goes on", async () => {
    fake.set({ sessions: [{ ...session, startsIn: 5 }] });
    expect(await claude.wake(here)).toMatchObject({ result: "later" });
    expect(fake.state.sessions.map(({ running }) => running)).toEqual([true, false]);
    expect(fake.heard().filter((heard) => heard.session === SESSION)).toEqual([]);
  });

  test("a copy that can't be stopped is named on the page", async () => {
    fake.set({ sessions: [{ ...session, startsIn: 1 }] });
    const { run, runInTerminal } = createRunner(fake.command);
    const stuck = createClaude(
      async (args, options) =>
        args[0] === "stop" ? { code: 1, output: "", errors: "no" } : run(args, options),
      runInTerminal,
    );
    const copy = () => fake.state.sessions[1]!.id.slice(0, 8);
    expect(await stuck.wake(here)).toEqual({
      result: "later",
      problem: `A copy of the session was started by mistake. Stop it: claude stop ${copy()}`,
    });
  });

  test("a restarted session that isn't back yet gets the call later, not a copy", async () => {
    fake.set({ sessions: [{ ...session, build: "old" }] });
    const { run, runInTerminal } = createRunner(fake.command);
    const slow = createClaude(
      async (args, options) => {
        const ran = await run(args, options);
        if (args[0] === "respawn") fake.set({ sessions: [{ ...session, startsIn: 1000 }] });
        return ran;
      },
      runInTerminal,
      async () => {},
    );
    expect(await slow.wake(here)).toMatchObject({
      result: "later",
      problem: expect.stringContaining("isn't back yet") as string,
    });
    expect(fake.heard()).toEqual([]);
    expect(fake.state.sessions).toHaveLength(1);
  });

  test("a session that is open in a terminal, or asks something, is left alone", async () => {
    fake.set({ sessions: [{ ...session, kind: "interactive" }] });
    expect(await claude.wake(here)).toMatchObject({
      result: "later",
      problem: expect.stringContaining("/bg") as string,
    });
    fake.set({ sessions: [{ ...session, asking: true }] });
    expect(await claude.wake(here)).toMatchObject({ result: "later" });
    expect(fake.heard()).toEqual([]);
  });

  test("a session that starts to ask in the meantime gets the call later", async () => {
    fake.set({ sessions: [session] });
    const { run, runInTerminal } = createRunner(fake.command);
    const late = createClaude(run, async (args, options) => {
      fake.set({ sessions: [{ ...session, asking: true }] });
      return runInTerminal(args, options);
    });
    expect(await late.wake(here)).toMatchObject({
      result: "later",
      problem: expect.stringContaining("not sent") as string,
    });
    expect(fake.heard()).toEqual([]);
  });

  test("an idle session that runs an older build is restarted, and gets the call", async () => {
    fake.set({ sessions: [{ ...session, build: "old" }] });
    expect(await claude.wake(here)).toEqual({ result: "rung" });
    expect(fake.heard()).toEqual([{ session: SESSION, text: WORDS }]);
    expect(fake.state.sessions).toMatchObject([{ id: SESSION, restarts: 1 }]);
  });

  test("a session that is at work on an older build isn't cut off", async () => {
    fake.set({ sessions: [{ ...session, build: "old", busy: true }] });
    expect(await claude.wake(here)).toMatchObject({
      result: "later",
      problem: expect.stringContaining("has to finish first") as string,
    });
    expect(fake.heard()).toEqual([]);
    expect(fake.state.sessions[0]?.restarts).toBeUndefined();
  });

  test("a restart that doesn't help is tried once, and the page gets the reason", async () => {
    fake.set({ sessions: [{ ...session, build: "stuck" }] });
    expect(await claude.wake(here)).toEqual({
      result: "later",
      problem:
        '"a session" is running in the background (0f9a1c2e). Your prompt was not sent to it: it runs a different Claude Code build.',
    });
    expect(fake.heard()).toEqual([]);
    expect(fake.state.sessions[0]?.restarts).toBe(1);
  });

  test("a busy session on the right build gets the call as its next turn", async () => {
    fake.set({ sessions: [{ ...session, busy: true }] });
    expect(await claude.wake(here)).toEqual({ result: "rung" });
    expect(fake.state.sessions[0]?.restarts).toBeUndefined();
  });

  test("what only I can fix isn't tried again by itself", async () => {
    expect(await claude.wake(here)).toMatchObject({
      result: "failed",
      problem: `No conversation found with session ID: ${SESSION}`,
    });
    fake.set({ trusted: false, sessions: [{ ...session, running: false }] });
    expect(await claude.wake(here)).toMatchObject({ result: "failed" });
  });

  test("a claude command that is signed out, missing or stuck means later", async () => {
    fake.set({ signedIn: false });
    expect(await claude.wake(call)).toMatchObject({ result: "later" });
    const { run, runInTerminal } = createRunner("/nowhere/claude");
    const missing = createClaude(run, runInTerminal);
    expect(await missing.wake(call)).toMatchObject({ result: "later" });
    expect(await missing.signIn()).toEqual({ signedIn: null, endsAt: null });
    await expect(createRunner("sleep").run(["5"], { timeoutMs: 50 })).rejects.toThrow("too long");
  });

  test("it knows whether Claude Code is signed in, and until when", async () => {
    const endsAt = Date.parse("2027-01-20T00:00:00Z");
    fake.set({ signInEndsAt: endsAt });
    expect(await claude.signIn()).toEqual({ signedIn: true, endsAt });
    fake.set({ signInEndsAt: null });
    expect(await claude.signIn()).toEqual({ signedIn: true, endsAt: null });
    fake.set({ signedIn: false });
    expect(await claude.signIn()).toMatchObject({ signedIn: false });
  });

  test("nothing that the hub sends can become a command", async () => {
    const outcome = { result: "failed", problem: expect.any(String) as string };
    expect(await claude.wake({ ...call, agent: "x; rm -rf ~" })).toEqual(outcome);
    expect(await claude.wake({ ...here, session: "--dangerously-skip-permissions" })).toEqual(
      outcome,
    );
    expect(await claude.wake({ ...call, session: SESSION })).toEqual(outcome);
    for (const text of ["/clear", "!rm -rf ~", "--help", " /clear", ""]) {
      expect(await claude.wake({ ...call, text })).toEqual(outcome);
    }
    expect(fake.heard()).toEqual([]);
    const nasty = ["claude", "$(touch x)", `"; touch x; "`];
    const { argv, env } = terminalCommand("linux", nasty);
    expect(argv.join(" ")).not.toContain("touch");
    expect(Object.values(env)).toEqual(["/bin/sh", ...nasty]);
    expect(terminalCommand("darwin", nasty).argv).toEqual(["-q", "/dev/null", ...nasty]);
    const { runInTerminal } = createRunner("printf");
    const words = `a "quoted" $HOME \`word\``;
    expect(await runInTerminal(["<%s>", words], { until: />/, timeoutMs: 5000 })).toBe(
      `<${words}>`,
    );
    expect(plain("\u001b]0;title\u0007\u001b[1;32mhi\u001b[0m\r\r\nyou")).toBe("hi\nyou");
  });
});

describe("the loop", () => {
  const reports: BoxReport[] = [];
  const lines: string[] = [];
  let calls: Call[][];
  let outcome: Outcome;
  let down: boolean;
  let now: number;
  let signedIn: boolean;
  let checks: number;
  let woken: string[];
  let release: (() => void) | null;
  const listener = { keep: vi.fn<Listener["keep"]>(), stop: vi.fn<Listener["stop"]>() };

  beforeEach(() => {
    reports.length = lines.length = 0;
    calls = [];
    outcome = { result: "rung" };
    down = false;
    now = checks = 0;
    signedIn = true;
    woken = [];
    release = null;
    vi.clearAllMocks();
  });

  const makeBox = (wait?: Promise<void>) =>
    new Box({
      hub: {
        ask: async (report) => {
          if (down) throw new Error("The hub isn't answering.");
          reports.push(report);
          return { calls: calls.shift() ?? [], sockudo: null } satisfies BoxAnswer;
        },
        authorize: async () => "",
      },
      claude: {
        wake: async ({ id }) => {
          woken.push(id);
          await wait;
          return outcome;
        },
        signIn: async () => {
          checks += 1;
          return { signedIn, endsAt: 7 };
        },
      },
      listener,
      host: "homelab",
      cloud: true,
      now: () => now,
      log: (line) => void lines.push(line),
    });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  test("a call is answered as soon as the session has it", async () => {
    calls = [[call]];
    await makeBox().ask();
    await settle();
    expect(reports).toMatchObject([
      { host: "homelab", cloud: true, signedIn: true, signInEndsAt: 7, wantsCalls: true, done: [] },
      { done: [{ id: "c1", result: "rung" }] },
    ]);
    expect(lines).toEqual(["Woke claw-12."]);
  });

  test("an answer that the hub didn't get is given again, once", async () => {
    calls = [[call]];
    const wait = new Promise<void>((resolve) => (release = resolve));
    const box = makeBox(wait);
    await box.ask();
    down = true;
    release?.();
    await settle();
    down = false;
    await box.ask();
    await box.ask();
    expect(reports.map(({ done }) => done.length)).toEqual([0, 1, 0]);
    expect(lines).toEqual(["Woke claw-12.", "The hub isn't answering.", "The hub answers again."]);
  });

  test("a call that is in hand isn't started twice", async () => {
    calls = [[call], [call]];
    const box = makeBox(new Promise<void>((resolve) => (release = resolve)));
    await box.ask();
    await box.ask();
    release?.();
    await settle();
    expect(woken).toEqual(["c1"]);
  });

  test("stopping finishes what is in hand, tells the hub, and takes nothing new", async () => {
    calls = [[call], [here]];
    const box = makeBox(new Promise<void>((resolve) => (release = resolve)));
    await box.ask();
    const stopping = box.stop();
    release?.();
    await stopping;
    expect(reports.at(-1)).toMatchObject({ wantsCalls: false, done: [{ id: "c1" }] });
    expect(woken).toEqual(["c1"]);
  });

  test("the sign-in is looked at now and then, and each time while it is gone", async () => {
    const box = makeBox();
    await box.ask();
    now += 60_000;
    await box.ask();
    expect(checks).toBe(1);
    now += 10 * 60_000;
    signedIn = false;
    await box.ask();
    await box.ask();
    expect(checks).toBe(3);
    expect(lines).toEqual(["Claude Code isn't signed in here. Run: claude auth login"]);
    signedIn = true;
    await box.ask();
    expect(reports.at(-1)?.signedIn).toBe(true);
  });
});

describe("the signal", () => {
  const config = (url: string) =>
    loadConfig({
      BASE_URL: "https://hub.test",
      SESSION_SECRET: "s".repeat(32),
      EVENT_SECRET: "e".repeat(32),
      GITHUB_CLIENT_ID: "client",
      GITHUB_CLIENT_SECRET: "client-secret",
      SOCKUDO_URL: url,
      SOCKUDO_APP_ID: "hub",
      SOCKUDO_APP_KEY: "hub-key",
      SOCKUDO_APP_SECRET: "sockudo-app-secret",
    }).sockudo!;

  test("a box hears about calls, not about the page's news, and mends its line", async () => {
    const sockudo = await new FakeSockudo().listen();
    const settings = config(sockudo.url);
    const heard = vi.fn<() => void>();
    let refuse = true;
    const listener = createListener({
      authorize: async (socketId) => {
        if (refuse) throw new Error("The hub isn't answering.");
        return signSubscription(settings, socketId, BOX_CHANNEL);
      },
      onSignal: heard,
    });
    const keep = () =>
      listener.keep({ key: settings.key, url: settings.url, channel: BOX_CHANNEL });
    const listening = () => vi.waitFor(() => expect(sockudo.subscribers(BOX_CHANNEL)).toBe(1));
    keep();
    await new Promise((resolve) => setTimeout(resolve, 100));
    refuse = false;
    keep();
    await listening();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));

    const signal = createSignal(settings, { delayMs: 1 });
    signal.changed();
    await vi.waitFor(() => expect(sockudo.log).toContain("changed on private-hub: {}"));
    expect(heard).toHaveBeenCalledTimes(1);
    signal.calling();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(2));
    // A line that works is kept.
    keep();
    await new Promise((resolve) => setTimeout(resolve, 50));
    keep();
    expect(sockudo.subscribers(BOX_CHANNEL)).toBe(1);
    expect(heard).toHaveBeenCalledTimes(2);

    sockudo.hangUp();
    await vi.waitFor(() => expect(sockudo.subscribers(BOX_CHANNEL)).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    keep();
    await listening();
    listener.stop();
    await vi.waitFor(() => expect(sockudo.subscribers(BOX_CHANNEL)).toBe(0));
    sockudo.close();
  });
});

describe("setting it up", () => {
  test("the settings are for this person's eyes only", () => {
    const folder = mkdtempSync(join(tmpdir(), "settings-"));
    const path = settingsPath({ XDG_CONFIG_HOME: folder });
    expect(readSettings(path)).toBeNull();
    const settings = { url: "https://hub.test", key: "hub_x", cloud: true };
    writeSettings(path, settings);
    expect(readSettings(path)).toEqual(settings);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    writeFileSync(path, "{}");
    expect(readSettings(path)).toBeNull();
    expect(readFileSync(path, "utf8")).toBe("{}");
  });

  test("the key only goes to an address that nobody can listen in on", () => {
    expect(hubAddress("hub.dt.in.th")).toBe("https://hub.dt.in.th");
    expect(hubAddress("https://hub.dt.in.th/connections")).toBe("https://hub.dt.in.th");
    expect(hubAddress("http://localhost:8787")).toBe("http://localhost:8787");
    expect(hubAddress("http://hub.dt.in.th")).toBeNull();
    expect(hubAddress("not an address")).toBeNull();
  });

  test("a hub that is away, or another site at its address, is said in words", async () => {
    const report = { host: "homelab", done: [] } as unknown as BoxReport;
    const answers = vi.spyOn(globalThis, "fetch");
    const ask = (answer: Response | Error) => {
      if (answer instanceof Error) answers.mockRejectedValueOnce(answer);
      else answers.mockResolvedValueOnce(answer);
      return createHub("https://hub.test", "hub_x").ask(report);
    };
    await expect(ask(new TypeError("fetch failed"))).rejects.toThrow("isn't answering");
    await expect(ask(new Response("{}", { status: 401 }))).rejects.toThrow("doesn't know this box");
    await expect(ask(new Response("", { status: 503 }))).rejects.toThrow("503");
    await expect(ask(new Response("<html>"))).rejects.toThrow("other than the hub");
    answers.mockRestore();
  });

  test("the service leaves the sessions alone when it restarts", () => {
    const unit = serviceUnit({ node: "/opt/no de", program: "/home/a/100%.mjs", path: "/a:/b" });
    expect(unit).toContain('ExecStart="/opt/no de" "/home/a/100%%.mjs" run');
    expect(unit).toContain('Environment="PATH=/a:/b"');
    expect(unit).toContain("KillMode=process");
  });
});
