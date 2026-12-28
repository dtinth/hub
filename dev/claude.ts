#!/usr/bin/env node
/**
 * Stands in for the `claude` command. It does what Claude Code's documentation says the real one does
 * with a message for a session, and it is as picky. `FakeClaude` sets it up and reads what it heard.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeState } from "./fakeClaude.ts";

const folder = process.env["FAKE_CLAUDE"] ?? "";
const file = join(folder, "state.json");
const state = JSON.parse(readFileSync(file, "utf8")) as FakeState;
const save = () => writeFileSync(file, JSON.stringify(state));
const args = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const after = (flag: string) => args[args.indexOf(flag) + 1] ?? "";
const hear = (session: string, text: string) =>
  appendFileSync(join(folder, "heard.jsonl"), `${JSON.stringify({ session, text })}\n`);

function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

if (args[0] === "auth" && args[1] === "status") {
  const { signedIn, signInEndsAt } = state;
  const loginExpiresAt = signInEndsAt === null ? null : new Date(signInEndsAt).toISOString();
  const authMethod = signedIn ? "claude.ai" : "none";
  console.log(JSON.stringify({ loggedIn: signedIn, authMethod, loginExpiresAt }, null, 2));
  process.exit(signedIn ? 0 : 1);
}

if (args[0] === "agents" && has("--json") && has("--all")) {
  const entries = state.sessions.map((entry) => {
    const { id, kind, asking, busy = false, startsIn = 0 } = entry;
    const running = entry.running && startsIn === 0;
    if (startsIn > 0) entry.startsIn = startsIn - 1;
    const doing = asking ? "blocked" : busy ? "working" : "done";
    return {
      cwd: folder,
      kind,
      startedAt: 0,
      sessionId: id,
      ...(kind === "background" ? { id: id.slice(0, 8), state: doing } : {}),
      ...(running ? { pid: 4242, status: asking ? "waiting" : busy ? "busy" : "idle" } : {}),
    };
  });
  save();
  console.log(JSON.stringify(entries, null, 2));
  process.exit();
}

if (args[0] === "respawn") {
  const session = state.sessions.find(({ id }) => id.slice(0, 8) === args[1]);
  if (!session) refuse(`No background session matches ${args[1]}`);
  if (session.build === "old") delete session.build;
  session.restarts = (session.restarts ?? 0) + 1;
  session.startsIn = 1;
  save();
  console.log(`respawned ${args[1]}`);
  process.exit();
}

if (args[0] === "stop") {
  const session = state.sessions.find(({ id }) => id.slice(0, 8) === args[1]);
  if (!session) refuse(`No background session matches ${args[1]}`);
  session.running = false;
  save();
  console.log(`stopped ${args[1]}`);
  process.exit();
}

if (!state.signedIn) refuse("Not logged in · Please run /login");

if (has("--cloud")) {
  const session = after("--cloud");
  const problem = {
    open: null,
    archived: `cloud session ${session} is archived and cannot accept new messages`,
    gone: `Session not found: ${session}`,
  }[state.cloud[session] ?? "gone"];
  if (problem === null) hear(session, after("-p"));
  console.log(
    JSON.stringify(
      problem === null
        ? { ok: true, session_id: session, url: "https://claude.ai/code" }
        : { ok: false, session_id: session, error: problem },
    ),
  );
  process.exit(problem === null ? 0 : 1);
}

const wanted = after("--resume");
const words = args.at(-1) ?? "";
const session = state.sessions.find(({ id }) => id === wanted);
if (!session) refuse(`No conversation found with session ID: ${wanted}`);

if (has("--bg")) {
  if (!state.trusted) refuse("Workspace not trusted. Run claude in it once.");
  let { id } = session;
  if (session.running) {
    id = crypto.randomUUID();
    state.sessions.push({ id, kind: "background", running: true, asking: false });
    console.log(
      `note: session ${wanted.slice(0, 8)} is already running in the background, so this started a copy as ${id.slice(0, 8)}. \`claude attach ${wanted.slice(0, 8)}\` opens the original.`,
    );
  } else {
    session.kind = "background";
    session.running = true;
  }
  save();
  hear(id, words);
  console.log(`\u001b[32mbackgrounded\u001b[39m · ${id.slice(0, 8)} · a session`);
  process.exit();
}

if (!session.running) refuse("The stand-in only opens running sessions.");
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  refuse(`Session ${wanted} is running in the background. Open it: claude attach ${wanted}`);
}
const short = wanted.slice(0, 8);
console.log(`Sending your prompt to the background session (${short})…`);
if (session.asking || /^[/!]/.test(words)) {
  refuse(`"a session" is running. Your prompt was not sent to it: it waits for an answer.`);
}
if (session.build !== undefined) {
  // Word for word what 2.1.358 printed on a real box, with the line breaks of its terminal.
  refuse(
    `"a session" is running in the background (${short}). Your prompt was\nnot sent to it: it runs a different Claude Code build. Run \`claude attach\n${short}\` to open it, or \`claude stop ${short}\` first to resume it here.\nAdd --fork-session to branch off a copy instead.`,
  );
}
hear(wanted, words);
console.log(
  `\u001b[2mSent your prompt to the background session (${wanted}); opening it…\u001b[22m`,
);
console.log("\u001b[2J\u001b[Han old error: Your prompt was not sent");
// The session's own screen stays open until the terminal goes away.
setInterval(() => {}, 1000);
