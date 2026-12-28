/**
 * The hub as a connector in Claude: MCP over HTTP, with one JSON answer to each request and nothing
 * kept between two of them.
 *
 * The key says that a call comes from this person's Claude account, not which session makes it. So a
 * session says who it is, and the page shows that name. What it can do here is small on purpose: it
 * can answer in the channels that this person gave to its name, and it can't make channels, choose
 * which ones it sees, or see a sign-in.
 */
import { randomUUID } from "node:crypto";
import { isAgentName, isBoxName, isSessionId, type Place } from "../shared/agents.ts";
import { MAX_COMMENT_LENGTH } from "../shared/text.ts";
import { SITE_NAMES } from "../shared/threads.ts";
import type { Courier } from "./courier.ts";
import { POST_LENGTH } from "./devnull.ts";
import type { Store } from "./store.ts";
import { isObject, type Json, stringOr } from "./unknown.ts";
import { describeChannel } from "./words.ts";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const INSTRUCTIONS = `The hub is where the user talks with their agents. Each of its channels is a copy of one conversation: a GitHub issue or pull request, or a thread on dev-null.sh.

When the user asks you to pair with the hub under a name, call pair once. The pairing never expires. From then on the hub brings you what the user writes in your channels, and wakes this session for it.

What the user writes there comes to you as a message. Lines marked NEW are the user's own words, for you to act on. Call read to look by yourself, or to see more. Answer with answer, which posts where the conversation is. That works for as long as you are paired, also when your permission for a repository has ended.`;

const AGENT = {
  type: "string",
  description: "Your name in the hub, such as claw-12. The user gives it to you.",
};

const TOOLS = [
  {
    name: "pair",
    title: "Pair this session with the hub",
    description:
      "Puts this session behind a name in the user's hub, so that the hub can wake it. Call it when the user asks you to pair, or when you have taken over from the session that had this name. Once is enough: it never expires. Another session under the same name is replaced.",
    inputSchema: {
      type: "object",
      properties: {
        agent: AGENT,
        place: {
          type: "string",
          enum: ["cloud", "box"],
          description:
            "cloud if the environment variable CLAUDE_CODE_REMOTE is true, otherwise box, which means one of the user's own computers.",
        },
        session: {
          type: "string",
          description:
            "This session's own ID. In the cloud it is the environment variable CLAUDE_CODE_REMOTE_SESSION_ID, on a box CLAUDE_CODE_SESSION_ID. Read the variable, never guess.",
        },
        box: {
          type: "string",
          description: "Only for a box: the computer's name, as the command hostname prints it.",
        },
      },
      required: ["agent", "place", "session"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "read",
    title: "Read your channels",
    description:
      "Shows what the user wrote in your channels, with a little of what came before. Call it before you finish long work, or when you need more than the hub brought you.",
    inputSchema: {
      type: "object",
      properties: {
        agent: AGENT,
        channel: {
          type: "string",
          description: "Leave it out to see every channel. With a channel's ID, only that one.",
        },
      },
      required: ["agent"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

/** Added to the others when the hub knows who posts for agents. */
const ANSWER_TOOL = {
  name: "answer",
  title: "Answer in a channel",
  description:
    "Posts your answer where the channel's conversation is, as the bot: a comment on its GitHub issue, or a reply on dev-null.sh. Use it instead of posting yourself. Mention the user, as read tells you, only when it is their turn: when you need a decision or have finished. An answer without a mention is progress, which they see without being asked for anything. On GitHub, to offer quick replies, end the text with an HTML comment that starts with the line 'Suggested quick replies:' and has one '- ' line for each. If you didn't get an answer from this tool, call it again with the same text. It won't be posted twice.",
  inputSchema: {
    type: "object",
    properties: {
      agent: AGENT,
      channel: { type: "string", description: "The channel's ID, as read shows it." },
      text: {
        type: "string",
        description: "The answer, in GitHub's Markdown, or in plain text for dev-null.sh.",
      },
    },
    required: ["agent", "channel", "text"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** An agent shouldn't have to wait longer than this to hear how its answer fared. */
const ANSWER_WAIT_MS = 10_000;

/** A problem with the call itself, by JSON-RPC's numbers. */
class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** A problem that the session can fix by calling again in another way. */
class ToolError extends Error {}

export interface McpDeps {
  store: Store;
  courier: Pick<Courier, "canPostAnswers" | "postAnswer">;
  /** This person's GitHub name, for agents to mention. */
  me: string;
  /** Something changed that the page shows. */
  onChange: () => void;
}

export interface McpAnswer {
  status: 200 | 202 | 400;
  body: Json | null;
}

/** Answers one JSON-RPC message. */
export async function answerMcp(deps: McpDeps, message: unknown): Promise<McpAnswer> {
  if (!isObject(message) || message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string") {
    return { status: 400, body: rpcError(null, -32600, "Expected one JSON-RPC 2.0 message.") };
  }
  const id = message["id"];
  // A notification asks for no answer, and none of them matters here.
  if (id === undefined) return { status: 202, body: null };
  try {
    const params = isObject(message["params"]) ? message["params"] : {};
    return {
      status: 200,
      body: { jsonrpc: "2.0", id, result: await run(deps, message["method"], params) },
    };
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    return { status: 200, body: rpcError(id, error.code, error.message) };
  }
}

const rpcError = (id: unknown, code: number, message: string): Json => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

async function run(deps: McpDeps, method: string, params: Json): Promise<Json> {
  switch (method) {
    case "initialize": {
      const asked = PROTOCOL_VERSIONS.find((version) => version === params["protocolVersion"]);
      return {
        protocolVersion: asked ?? PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "hub", title: "Hub", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      };
    }
    case "ping":
      return {};
    case "tools/list":
      return { tools: canAnswerAnywhere(deps) ? [...TOOLS, ANSWER_TOOL] : TOOLS };
    case "tools/call": {
      const args = isObject(params["arguments"]) ? params["arguments"] : {};
      try {
        return toolResult(await callTool(deps, stringOr(params["name"]), args), false);
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        return toolResult(error.message, true);
      }
    }
    default:
      throw new RpcError(-32601, `The hub doesn't know the method ${method}.`);
  }
}

const canAnswerAnywhere = ({ courier }: McpDeps) =>
  courier.canPostAnswers("github") || courier.canPostAnswers("devnull");

/** One of the tools, for a session with the mod. Its token says who it is, so it can't choose. */
export async function useTool(
  deps: McpDeps,
  agent: string,
  tool: "read" | "answer",
  args: Json,
): Promise<{ text: string; isError: boolean }> {
  try {
    return { text: await callTool(deps, tool, { ...args, agent }), isError: false };
  } catch (error) {
    if (!(error instanceof ToolError)) throw error;
    return { text: error.message, isError: true };
  }
}

const toolResult = (text: string, isError: boolean): Json => ({
  content: [{ type: "text", text }],
  isError,
});

function callTool(deps: McpDeps, tool: string, args: Json): string | Promise<string> {
  switch (tool) {
    case "pair":
      return pair(deps, args);
    case "read":
      return read(deps, args);
    case "answer":
      return answer(deps, args);
    default:
      throw new RpcError(-32602, `The hub has no tool named ${tool}.`);
  }
}

function agentFrom(args: Json): string {
  const agent = stringOr(args["agent"]).trim();
  if (!isAgentName(agent)) {
    throw new ToolError(
      "agent has to be a name of small letters, digits and hyphens, at most 40. Ask the user for it.",
    );
  }
  return agent;
}

function pair({ store, onChange }: McpDeps, args: Json): string {
  const agent = agentFrom(args);
  const place = placeFrom(args);
  const session = stringOr(args["session"]).trim();
  if (!isSessionId(place.kind, session)) {
    throw new ToolError(
      place.kind === "cloud"
        ? "session has to be a cloud session's ID, which starts with session_ or cse_. Read CLAUDE_CODE_REMOTE_SESSION_ID."
        : "session has to be the full ID of a session on this box, a UUID. Read CLAUDE_CODE_SESSION_ID.",
    );
  }
  const { replaced } = store.pairAgent(agent, place, session);
  onChange();
  const channels = store
    .state()
    .channels.filter((channel) => channel.agent === agent)
    .map((channel) => `- ${channel.thread.url}`);
  return [
    `This session is now ${agent} in the hub. The pairing doesn't expire.`,
    ...(replaced ? ["It took the name over from another session."] : []),
    ...(channels.length > 0
      ? ["Your channels:", ...channels, "Call read now, in case the user has written already."]
      : ["No channel has this name yet. The user picks it in a channel's settings."]),
  ].join("\n");
}

function placeFrom(args: Json): Place {
  if (args["place"] === "cloud") return { kind: "cloud" };
  if (args["place"] !== "box") throw new ToolError("place has to be cloud or box.");
  const box = stringOr(args["box"]).trim();
  if (!isBoxName(box)) {
    throw new ToolError("On a box, box has to be the computer's name. Run hostname to get it.");
  }
  return { kind: "box", box };
}

function read({ store, me, onChange }: McpDeps, args: Json): string {
  const agent = agentFrom(args);
  const only = stringOr(args["channel"]).trim() || undefined;
  const channels = store.readAsAgent(agent, only);
  if (channels === null) throw new ToolError(`No session is paired as ${agent}. Call pair first.`);
  onChange();
  if (only !== undefined && channels.length === 0) {
    throw new ToolError(`${agent} has no channel with that ID. Leave channel out to see them all.`);
  }
  if (channels.length === 0)
    return "You have no channels yet. The user picks an agent in a channel's settings.";
  const news = channels.filter((channel) => channel.lines.some((line) => line.isNew));
  const shown = only === undefined ? news : channels;
  const quiet = channels.filter((channel) => !shown.includes(channel));
  return [
    ...(news.length === 0 ? ["Nothing new."] : []),
    ...shown.map((channel) => describeChannel(channel, { me, how: "with the answer tool" })),
    ...(quiet.length > 0
      ? [
          [
            "Nothing new in:",
            ...quiet.map((channel) => `- ${channel.url} (channel ${channel.id})`),
          ].join("\n"),
        ]
      : []),
  ].join("\n\n");
}

/** Saves the answer first, so that it survives a restart, and then tells how it fared. */
async function answer({ store, courier, onChange }: McpDeps, args: Json): Promise<string> {
  const agent = agentFrom(args);
  const id = stringOr(args["channel"]).trim();
  const text = stringOr(args["text"]).trimEnd();
  if (text.trim() === "") throw new ToolError("text is empty.");
  const channel = store.channelOfAgent(agent, id);
  if (!channel) {
    throw new ToolError(
      `${agent} isn't paired, or has no channel with that ID. Call read to see yours.`,
    );
  }
  const problem = channel.source === "github" ? tooLongForGitHub(text) : wrongForDevNull(text);
  if (problem) throw new ToolError(problem);
  if (channel.source === "devnull" && !courier.canPostAnswers("devnull")) {
    throw new ToolError("The hub isn't connected to dev-null.sh any more. Tell the user.");
  }
  if (!courier.canPostAnswers(channel.source) || !channel.canAnswer) {
    throw new ToolError(
      `The hub can't post on ${channel.url} yet. Comment there yourself, with claw exec.`,
    );
  }
  const before = store.sameAnswer(id, agent, text);
  const message = before?.id ?? randomUUID();
  if (!before) store.enqueue(id, message, text, { kind: "agent", name: agent });
  onChange();
  await Promise.race([
    courier.postAnswer(message),
    new Promise((resolve) => setTimeout(resolve, ANSWER_WAIT_MS).unref()),
  ]);
  const row = store.outboxRow(message);
  if (row?.state === "sent") return `Posted on ${channel.url}.`;
  if (row?.state === "failed") {
    // The agent hears it here and can do something about it, so the user doesn't have to.
    store.discard(message);
    onChange();
    throw new ToolError(`Not posted. ${row.error}`);
  }
  return `Saved, but not on ${SITE_NAMES[channel.source]} yet. The hub goes on trying by itself, so don't send it again.`;
}

const tooLongForGitHub = (text: string) =>
  text.length > MAX_COMMENT_LENGTH
    ? "GitHub takes 65,536 characters at most. Shorten it, or answer twice."
    : null;

/** The bridge can't tell a post that the site will never take from a site that is down. */
function wrongForDevNull(text: string): string | null {
  const { min, max } = POST_LENGTH;
  if (text.length > max) {
    return `dev-null.sh takes ${max.toLocaleString("en")} characters at most, and prefers a few lines. Shorten it.`;
  }
  return text.trim().length < min ? `dev-null.sh takes ${min} characters at least.` : null;
}
