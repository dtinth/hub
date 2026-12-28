/**
 * Ties a session of Claude Code to the hub, from inside the session.
 *
 * It keeps one question open at the hub. When this person writes in the session's channel, the hub
 * answers it with their words, and they start a turn here. So the message arrives at once, and this
 * computer needs nothing but Claude Code.
 */
import type { Mods, On } from "./api.ts";
import {
  type Answer,
  type Done,
  hubAddress,
  readAnswer,
  readJson,
  readTie,
  type Tie,
} from "./words.ts";

const TICK_MS = 1000;
/** The hub answers a question after 20 seconds at the latest. */
const TIMEOUT_MS = 30_000;
/** In ticks: how long to rest when there is nothing to wait for, and when the hub doesn't answer. */
const REST = 15;
const REST_AFTER_TROUBLE = 3;
const ANSWER = "mcp__hub-channel__answer";
const READ = "mcp__hub-channel__read";

let configured = "";
let session = "";
let box = "";
let tie: Tie | null = null;
/** One question at a time. */
let asking = false;
let rest = 0;
/** The message that waits for Claude to finish its turn. */
let holding: string | null = null;
/** After the user stops a turn, Claude Code takes nothing from a mod until they type something. */
let held = false;
let problem = "";

/** The hub doesn't know this session any more, or its code has ended. */
class Forgotten extends Error {}

const keyOf = (id: string): string => `session:${id}`;
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

async function post(
  $: Mods,
  hub: string,
  path: string,
  token: string | null,
  body: unknown,
): Promise<Record<string, unknown>> {
  const response = await $.http.fetch(`${hub}/session/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
    timeoutMs: TIMEOUT_MS,
    // A redirect could take the token to another address.
    redirect: "manual",
  });
  const answer = readJson(response.text);
  if (response.status === 401) throw new Forgotten("The hub doesn't know this session.");
  if (response.ok) return answer;
  const said = answer["error"];
  throw new Error(typeof said === "string" ? said : `The hub said no (${response.status}).`);
}

async function keep($: Mods, next: Tie): Promise<void> {
  tie = next;
  await $.store.set(keyOf(session), next);
}

async function forget($: Mods): Promise<void> {
  tie = null;
  holding = null;
  held = false;
  show($, "");
  await $.store.delete(keyOf(session));
}

function show($: Mods, text: string): void {
  if (text === problem) return;
  problem = text;
  $.ui.status(text === "" ? undefined : text);
}

/** Picks up where an earlier process of this session stopped. */
async function pickUp($: Mods): Promise<void> {
  session = await $.session.id();
  tie = readTie(await $.store.get(keyOf(session)));
  holding = null;
  held = false;
  rest = 0;
}

/** Runs every second, and asks unless a question is open already. */
async function tick($: Mods): Promise<void> {
  if (tie === null || asking) return;
  if (rest > 0) {
    rest -= 1;
    return;
  }
  asking = true;
  try {
    while (await exchange($));
  } catch (error) {
    rest = REST_AFTER_TROUBLE;
    show($, `The hub isn't answering, trying again. ${messageOf(error)}`);
  } finally {
    asking = false;
  }
}

/** Asks once. True if the next question should follow at once. */
async function exchange($: Mods): Promise<boolean> {
  if (tie === null) return false;
  const from = tie;
  const { done } = from;
  const ready = !held && holding === null;
  let answer: Answer;
  try {
    const report = { session, agent: from.agent, ready, holding, done };
    answer = readAnswer(await post($, from.hub, "listen", from.token, report));
  } catch (error) {
    if (!(error instanceof Forgotten)) throw error;
    if (tie?.token !== from.token) return false;
    $.ui.log(
      from.code === null
        ? "The hub has ended this pairing. Type /hub to pair again."
        : "The code has ended. Type /hub for a new one.",
    );
    await forget($);
    return false;
  }
  // The user may have done something about it in the meantime.
  if (tie?.token !== from.token) return false;
  if (!held) show($, "");
  if (done !== null && tie.done === done) await keep($, { ...tie, done: null });
  switch (answer.state) {
    case "asking":
      return true;
    case "elsewhere":
      rest = REST;
      return false;
    case "paired":
      break;
  }
  if (tie.agent !== answer.agent) {
    await keep($, { ...tie, agent: answer.agent, code: null });
    $.ui.log(`Paired. In the hub, this session is ${answer.agent}.`);
  }
  if (answer.call !== null) {
    holding = answer.call.id;
    // Not awaited. It takes until Claude is free, and the hub has to hear that this session lives.
    void deliver($, from.token, answer.call);
  }
  if (ready && answer.call === null) return true;
  rest = REST;
  return false;
}

/** Starts a turn with a message, and has the next question say how that went. */
async function deliver($: Mods, token: string, call: { id: string; text: string }): Promise<void> {
  let refusal: string | undefined;
  try {
    ({ drop: refusal } = await $.prompt.submit({ text: call.text }));
  } catch (error) {
    refusal = messageOf(error);
  }
  if (tie?.token !== token || holding !== call.id) return;
  holding = null;
  rest = 0;
  let done: Done = { id: call.id, result: "rung" };
  if (refusal !== undefined) {
    held = true;
    const advice = "Claude was stopped in this session. Type something there, and it goes on.";
    done = { id: call.id, result: "later", problem: advice };
    show($, `A message from the hub waits until you type something here. (${refusal})`);
  }
  await keep($, { ...tie, done });
}

const describeCode = ({ hub, code }: Tie): string =>
  `To pair this session with the hub, open ${hub}/pair/${code} and check that it says ${code}. The code ends after ten minutes.`;

async function startPairing($: Mods): Promise<string> {
  const hub = hubAddress(configured);
  if (hub === null) return "The hub's address has to start with https://. Set it with /plugin.";
  try {
    if (box === "") box = (await $.process.run(["hostname"])).stdout.trim();
    const folder = await $.session.cwd();
    const request = { kind: "session", box, session, folder };
    const { code, token } = await post($, hub, "ask", null, request);
    if (typeof code !== "string" || typeof token !== "string") {
      return "Something other than the hub is answering at that address.";
    }
    const next = { hub, token, code, agent: null, done: null };
    await keep($, next);
    rest = 0;
    return describeCode(next);
  } catch (error) {
    return `Couldn't ask the hub to pair. ${messageOf(error)}`;
  }
}

async function runCommand($: Mods, args: string): Promise<string> {
  if (args === "off") {
    if (tie === null) return "This session isn't paired.";
    const { hub, token } = tie;
    await forget($);
    try {
      await post($, hub, "leave", token, {});
    } catch (error) {
      return `This session doesn't listen any more, but the hub may still show it. ${messageOf(error)}`;
    }
    return "This session isn't paired any more.";
  }
  if (args !== "") return "Type /hub to pair this session, or /hub off to end that.";
  if (tie === null) return startPairing($);
  if (tie.code !== null) return describeCode(tie);
  return [`In the hub at ${tie.hub}, this session is ${tie.agent}.`, problem]
    .filter(Boolean)
    .join(" ");
}

async function callTool($: Mods, tool: "read" | "answer", args: unknown): Promise<string> {
  if (tie === null || tie.agent === null) {
    return "This session isn't paired with the hub. The user pairs it with /hub.";
  }
  try {
    const { text } = await post($, tie.hub, tool, tie.token, args);
    return typeof text === "string" ? text : "The hub gave no answer that makes sense.";
  } catch (error) {
    return `The hub didn't answer, so the outcome isn't certain. Call this again with the same text. It won't be posted twice. ${messageOf(error)}`;
  }
}

const CHANNEL = { type: "string", description: "The channel's ID, as the message shows it." };

export function register(on: On, options: { hub: string }): void {
  configured = options.hub;

  on("session.start", async ($, event, next) => {
    await pickUp($);
    $.clock.every(TICK_MS, () => void tick($));
    await $.tool.register({
      name: "answer",
      description:
        "Answers the user in the hub, which posts it where the channel's conversation is: on its GitHub issue, or on dev-null.sh. Use it when a message came from the hub. Mention the user, as the message tells you, only when it is their turn: when you need a decision or have finished. On GitHub, to offer quick replies, end the text with an HTML comment that starts with the line 'Suggested quick replies:' and has one '- ' line for each.",
      inputSchema: {
        type: "object",
        properties: {
          channel: CHANNEL,
          text: {
            type: "string",
            description: "The answer, in GitHub's Markdown, or in plain text for dev-null.sh.",
          },
        },
        required: ["channel", "text"],
      },
    });
    await $.tool.register({
      name: "read",
      description:
        "Shows what the user wrote in this session's channels in the hub, with a little of what came before. New messages arrive by themselves, so call it only when you need more than they show.",
      inputSchema: {
        type: "object",
        properties: { channel: CHANNEL },
      },
    });
    // Last, because it throws when another plugin has the name.
    await $.command.register({
      name: "hub",
      description: "Pair this session with the hub",
      argumentHint: "[off]",
      immediate: true,
    });
    return next(event);
  });

  // /clear and /resume change the session's ID without a new process.
  on("classic.SessionStart", async ($, event, next) => {
    const result = await next(event);
    const id = await $.session.id();
    if (id === session) return result;
    if (event.source === "clear" && tie !== null) {
      await $.store.delete(keyOf(session));
      session = id;
      await keep($, tie);
    } else {
      await pickUp($);
    }
    return result;
  });

  on("turn.complete", async (_$, event, next) => {
    if (event.agentId === undefined && held) {
      held = false;
      rest = 0;
    }
    return next(event);
  });

  on("command.run", { command: "hub" }, async ($, event) => ({
    text: await runCommand($, (event.args ?? "").trim()),
  }));

  on("tool.call", { tool: ANSWER }, async ($, { channel, text }) => ({
    result: await callTool($, "answer", { channel, text }),
  }));

  on("tool.call", { tool: READ }, async ($, { channel }) => ({
    result: await callTool($, "read", { channel }),
  }));
}
