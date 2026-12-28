/**
 * Pairs a session of the real Claude Code with the built hub, and has it leave again. CI runs it,
 * because it needs Claude Code with the mod installed, but no sign-in.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { StateView } from "../src/shared/types.ts";
import { FakeWorld } from "./fakeWorld.ts";

const PORT = 8787;
const run = promisify(execFile);
const world = await new FakeWorld().start(PORT);
const session = randomUUID();

async function ask(command: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("claude", ["-p", command, ...args], { timeout: 60_000 });
  console.log(`> ${command}\n${stdout}`);
  return stdout;
}

function expectWords(said: string, words: string): void {
  if (!said.includes(words)) throw new Error(`Expected "${words}" in: ${said}`);
}

const issue = world.sample().sidebar;
const call = await world.signIn();
const made = await call("POST", "/channels", { link: `${issue.repo}#${issue.number}` });
const { id: channel } = (await made.json()) as { id: string };
const paired = async (): Promise<unknown> => {
  const state = (await (await call("GET", "/state")).json()) as StateView;
  return state.agents.find(({ name }) => name === "claw-12")?.paired ?? null;
};

try {
  const code = (await ask("/hub", "--session-id", session)).match(/\/pair\/(\w+)/)?.[1];
  if (code === undefined) throw new Error("The session shows no code.");
  // The next process of the session still knows its code.
  expectWords(await ask("/hub", "--resume", session), code);
  const approved = await call("POST", `/pairings/${code}`, { channel, agent: "claw-12" });
  if (approved.status !== 201) throw new Error(await approved.text());
  if ((await paired()) === null) throw new Error("The hub doesn't know the session.");
  // Its token opens the hub, or the hub would still show it.
  expectWords(await ask("/hub off", "--resume", session), "isn't paired any more");
  if ((await paired()) !== null) throw new Error("The hub still knows the session.");
} finally {
  await world.stop();
}
