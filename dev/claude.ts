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
  const entries = state.sessions.map(({ id, kind, running, asking }) => ({
    cwd: folder,
    kind,
    startedAt: 0,
    sessionId: id,
    ...(kind === "background" ? { id: id.slice(0, 8), state: asking ? "blocked" : "done" } : {}),
    ...(running ? { pid: 4242, status: asking ? "waiting" : "idle" } : {}),
  }));
  console.log(JSON.stringify(entries, null, 2));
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
    console.log("note: that session is running already, so this is a copy of it");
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
if (session.asking || /^[/!]/.test(words)) {
  refuse(`${wanted} is running. Your prompt was not sent to it, because it waits for an answer.`);
}
hear(wanted, words);
console.log(
  `\u001b[2mSent your prompt to the background session (${wanted}); opening it…\u001b[22m`,
);
console.log("\u001b[2J\u001b[Han old error: Your prompt was not sent");
// The session's own screen stays open until the terminal goes away.
setInterval(() => {}, 1000);
