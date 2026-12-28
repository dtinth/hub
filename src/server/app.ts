/**
 * The hub's HTTP side, with six doors:
 *
 * - `/events/github` takes the events that claw forwards, signed the way GitHub signs its own.
 * - `/auth` signs in the one person who may use the hub.
 * - `/api` serves the page, for that person only.
 * - `/mcp` serves that person's agents, through the connector in Claude, with a key.
 * - `/box` serves the program on that person's own computers, each with a key of its own.
 * - `/session` serves sessions with the mod, each with a token of its own. Anyone may ask there to be
 *   paired, and only that person can approve it.
 *
 * Every other address gets the page.
 */
import { createHash, randomBytes } from "node:crypto";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { isAgentName } from "../shared/agents.ts";
import { MAX_COMMENT_LENGTH, shorten } from "../shared/text.ts";
import { parseThreadRef, threadLabel } from "../shared/threads.ts";
import type { BoxAnswer } from "../shared/calls.ts";
import { HOLD_MS, type PairingOffer, readCode, type SessionAnswer } from "../shared/sessions.ts";
import type { ErrorView, KeyView, MeView, NewKeyView, PairingView } from "../shared/types.ts";
import type { Config } from "./config.ts";
import { type Courier, describe } from "./courier.ts";
import { BridgeError, BridgeUnclearError, type DevNull, readCommitEvent } from "./devnull.ts";
import { type GitHubApi, GitHubError, GitHubUnclearError, readEvent } from "./github.ts";
import { bearer, hashKey, showOnce } from "./keys.ts";
import type { Line } from "./line.ts";
import { type Pairing, readPairingRequest, readSessionReport } from "./pairings.ts";
import { readBoxReport } from "./box.ts";
import { answerMcp, useTool } from "./mcp.ts";
import {
  openSession,
  sealSession,
  type Session,
  SESSION_RENEW_MS,
  SESSION_SECONDS,
} from "./session.ts";
import { verifySignature } from "./signature.ts";
import { BOX_CHANNEL, PAGE_CHANNEL, type Signal, signSubscription } from "./sockudo.ts";
import type { LoadedCall, Store } from "./store.ts";
import { isObject, type Json } from "./unknown.ts";
import { describeNews } from "./words.ts";

export interface AppDeps {
  config: Config;
  store: Store;
  github: GitHubApi;
  signal: Signal;
  courier: Courier;
  /** Null when the hub isn't connected to dev-null.sh. */
  devNull?: DevNull | null;
  /** Serves the built page. Left out in tests. */
  page?: MiddlewareHandler;
  /** The program for the boxes, as one file. Left out in tests. */
  boxProgram?: () => Promise<string>;
  /** Where the questions of listening sessions wait. */
  line: Line;
  /** For how long. Tests don't wait. */
  holdMs?: number;
  log?: (message: string) => void;
}

type Env = { Variables: { session: Session } };
type HubContext = Context<Env>;

/** GitHub's own limit for an event. */
const MAX_EVENT_BYTES = 25 * 1024 * 1024;
const MAX_API_BYTES = 1024 * 1024;
/** What anyone may send, before the hub knows who it is. */
const MAX_STRANGER_BYTES = 4096;
const UNKNOWN_SESSION = "The hub doesn't know this session.";
/** Opening the page catches up on channels that nobody has looked at for this long. */
const CATCH_UP_AGE_MS = 5 * 60_000;

/** A problem that the page can show as it is. */
class Problem extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 500;
  readonly code: ErrorView["code"] | undefined;
  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 422 | 500,
    message: string,
    code?: ErrorView["code"],
  ) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Only a path on this site, so that a link to the sign-in can't lead somewhere else. */
export function safePath(path: string | undefined): string {
  return path !== undefined && /^\/(?![/\\])[^\s\\]*$/.test(path) ? path : "/";
}

const isSocketId = (value: unknown): value is string =>
  typeof value === "string" && /^[\w.-]{1,100}$/.test(value);

export function createApp(deps: AppDeps): Hono<Env> {
  const { config, store, github, signal, courier, line } = deps;
  const holdMs = deps.holdMs ?? HOLD_MS;
  const log = deps.log ?? ((message: string) => console.warn(message));
  const secure = config.baseUrl.startsWith("https://");
  const redirectUri = `${config.baseUrl}/auth/callback`;
  // The __Host- prefix keeps other sites on the same parent domain from setting these.
  const SESSION_COOKIE = secure ? "__Host-hub_session" : "hub_session";
  const LOGIN_COOKIE = secure ? "__Host-hub_login" : "hub_login";
  const cookie = { httpOnly: true, secure, sameSite: "Lax", path: "/" } as const;

  const app = new Hono<Env>();

  app.use(async (c, next) => {
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "no-referrer");
    c.header("x-frame-options", "DENY");
  });

  app.onError((error, c) => {
    if (error instanceof Problem) return c.json(problemView(error), error.status);
    if (error instanceof HTTPException) {
      return c.json({ error: "That is too much for the hub to read at once." }, error.status);
    }
    if (error instanceof GitHubError) {
      const problem =
        error.status === 401
          ? new Problem(401, "GitHub no longer takes your sign-in.", "sign_in")
          : error.status === 404
            ? new Problem(404, "GitHub can't find that, or your sign-in can't see it.")
            : new Problem(422, `GitHub says: ${error.message}`);
      return c.json(problemView(problem), problem.status);
    }
    if (error instanceof BridgeError) {
      const problem =
        error.status === 401
          ? new Problem(422, "The dev-null.sh bridge no longer takes the hub's token.")
          : error.status === 404
            ? new Problem(404, "dev-null.sh has no such commit, or it isn't public yet.")
            : new Problem(422, `The dev-null.sh bridge says: ${error.message}`);
      return c.json(problemView(problem), problem.status);
    }
    // Never 502 or 504, because Cloudflare replaces those with a page of its own.
    if (error instanceof GitHubUnclearError || error instanceof BridgeUnclearError)
      return c.json({ error: error.message }, 500);
    log(`${c.req.method} ${c.req.path} failed: ${describe(error)}`);
    return c.json({ error: "Something went wrong in the hub." }, 500);
  });

  app.get("/healthz", (c) => c.text("ok"));

  // ── Events from claw ────────────────────────────────────────────────────────────────────────

  app.post("/events/github", bodyLimit({ maxSize: MAX_EVENT_BYTES }), async (c) => {
    const body = Buffer.from(await c.req.arrayBuffer());
    if (!verifySignature(config.eventSecret, body, c.req.header("x-hub-signature-256"))) {
      return c.json({ error: "The signature doesn't match EVENT_SECRET." }, 401);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return c.json({ error: "The body isn't JSON." }, 400);
    }
    const news = readEvent(config, c.req.header("x-github-event") ?? "", payload);
    if (!news) return c.json({ change: "ignored" });
    // Everything is saved before the answer goes out, because claw stops trying once it gets one.
    let change: string = "thread";
    if (news.type === "message") {
      change = store.receive(news.thread, news.message, news.occasion).change;
    } else if (news.type === "deleted") {
      change = store.receiveDeletion(news.thread, news.message);
    } else {
      store.receiveThread(news.thread);
    }
    if (change !== "duplicate" && change !== "stale") signal.changed();
    return c.json({ change });
  });

  app.post("/events/dev-null", bodyLimit({ maxSize: MAX_API_BYTES }), async (c) => {
    // 404 is what the bridge tries again, so nothing is lost while the settings aren't complete.
    if (!config.devNull) return c.json({ error: "This hub isn't connected to dev-null.sh." }, 404);
    const body = Buffer.from(await c.req.arrayBuffer());
    const signature = c.req.header("x-hub-signature-256");
    if (!verifySignature(config.devNull.eventSecret, body, signature)) {
      return c.json({ error: "The signature doesn't match DEVNULL_BRIDGE_SECRET." }, 401);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(body.toString("utf8"));
    } catch {
      return c.json({ error: "The body isn't JSON." }, 400);
    }
    const news = readCommitEvent(config, payload);
    if (!news) return c.json({ change: "ignored" });
    const { change } = store.receiveCommit(news.path, news.message, "created");
    if (change === "new" || change === "own") signal.changed();
    return c.json({ change });
  });

  // ── Agents, through the connector in Claude ─────────────────────────────────────────────────

  app.post("/mcp", bodyLimit({ maxSize: MAX_API_BYTES }), async (c) => {
    // No page may call this, not even with a key that somebody typed into it.
    if (c.req.header("origin") !== undefined) return c.json({ error: "Not from a page." }, 403);
    const key = bearer(c.req.header("authorization"));
    if (!key || !store.doorbell.openKey("connector", key)) {
      return c.json({ error: "The hub doesn't know this key." }, 401, {
        "www-authenticate": 'Bearer realm="hub"',
      });
    }
    const message: unknown = await c.req.json().catch(() => null);
    const { status, body } = await answerMcp(
      { store, courier, me: config.allowedLogin, onChange: () => signal.changed() },
      message,
    );
    return body === null ? c.body(null, status) : c.json(body, status);
  });
  app.all("/mcp", (c) => c.json({ error: "Only POST works here." }, 405, { allow: "POST" }));

  // ── The program on each box ─────────────────────────────────────────────────────────────────

  const sockudoFor = (channel: string) =>
    config.sockudo && { key: config.sockudo.key, url: config.sockudo.url, channel };

  const textOf = ({ news, agent, withMod }: LoadedCall) =>
    describeNews(news, { agent, withMod, me: config.allowedLogin });

  const box = new Hono<{ Variables: { box: KeyView } }>();

  box.use(bodyLimit({ maxSize: MAX_API_BYTES }), async (c, next) => {
    if (c.req.header("origin") !== undefined) return c.json({ error: "Not from a page." }, 403);
    const key = bearer(c.req.header("authorization"));
    const entry = key && store.doorbell.openKey("box", key);
    if (!entry) return c.json({ error: "The hub doesn't know this key." }, 401);
    c.set("box", entry);
    return next();
  });

  box.post("/calls", async (c) => {
    const report = readBoxReport(await c.req.json().catch(() => null));
    if (!report) return c.json({ error: "That isn't a box's report." }, 400);
    const { calls: loaded, changed } = store.answerBox(c.get("box").id, report);
    if (changed) signal.changed();
    const calls = loaded.map((call) => ({
      id: call.id,
      agent: call.agent,
      place: call.place,
      session: call.session,
      text: textOf(call),
    }));
    return c.json({ calls, sockudo: sockudoFor(BOX_CHANNEL) } satisfies BoxAnswer);
  });

  box.post("/listen", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const socketId = isObject(body) ? body["socketId"] : null;
    if (!config.sockudo || !isSocketId(socketId)) return c.json({ error: "No." }, 400);
    return c.json({ auth: signSubscription(config.sockudo, socketId, BOX_CHANNEL) });
  });

  app.route("/box", box);

  // ── Sessions with the mod, and pairing by code ──────────────────────────────────────────────

  const door = new Hono<{ Variables: { hash: string } }>();

  door.use(async (c, next) => {
    if (c.req.header("origin") !== undefined) return c.json({ error: "Not from a page." }, 403);
    return next();
  });

  /** The one door without a lock. All that comes of it is a code, which only this person can use. */
  door.post("/ask", bodyLimit({ maxSize: MAX_STRANGER_BYTES }), async (c) => {
    const request = readPairingRequest(await c.req.json().catch(() => null));
    if (!request) return c.json({ error: "That isn't a computer or a session." }, 400);
    const offer = store.pairings.ask(request);
    if (!offer) return c.json({ error: "Too many wait for a code to be approved." }, 429);
    return c.json({ code: offer.code, token: showOnce(offer.token) } satisfies PairingOffer);
  });

  door.use(bodyLimit({ maxSize: MAX_API_BYTES }), async (c, next) => {
    const token = bearer(c.req.header("authorization"));
    if (!token) return c.json({ error: UNKNOWN_SESSION }, 401);
    c.set("hash", hashKey(token));
    return next();
  });

  door.post("/listen", async (c) => {
    const report = readSessionReport(await c.req.json().catch(() => null));
    if (!report) return c.json({ error: "That isn't a session's report." }, 400);
    const hash = c.get("hash");
    const until = performance.now() + holdMs;
    for (;;) {
      if (line.closed) return c.json({ error: "The hub is restarting." }, 503);
      const found = store.answerSession(hash, report);
      if (!found) return c.json({ error: UNKNOWN_SESSION }, 401);
      const { agent, call, changed } = found;
      if (changed) signal.changed();
      const left = until - performance.now();
      const mayWait =
        agent === report.agent && (agent === null || (report.ready && report.holding === null));
      if (call || !mayWait || left <= 0) {
        const answer: SessionAnswer =
          agent === null
            ? { state: "asking" }
            : { state: "paired", agent, call: call && { id: call.id, text: textOf(call) } };
        return c.json(answer);
      }
      const why = await line.wait(hash, left, c.req.raw.signal);
      if (why === "elsewhere") return c.json({ state: "elsewhere" } satisfies SessionAnswer);
      if (why === "gone") {
        store.doorbell.noteGone(hash);
        return c.body(null);
      }
    }
  });

  for (const tool of ["read", "answer"] as const) {
    door.post(`/${tool}`, async (c) => {
      const agent = store.doorbell.agentWithToken(c.get("hash"));
      if (!agent) return c.json({ error: UNKNOWN_SESSION }, 401);
      const args: unknown = await c.req.json().catch(() => null);
      const mcp = { store, courier, me: config.allowedLogin, onChange: () => signal.changed() };
      return c.json(await useTool(mcp, agent.name, tool, isObject(args) ? args : {}));
    });
  }

  /** The session ends its pairing itself. */
  door.post("/leave", (c) => {
    const agent = store.doorbell.agentWithToken(c.get("hash"));
    if (agent && store.doorbell.unpair(agent.name)) signal.changed();
    return c.json({});
  });

  app.route("/session", door);

  /** The program holds no secret, so anyone may read it, as they may on GitHub. */
  app.get("/hub-box.mjs", async (c) => {
    if (!deps.boxProgram) return c.json({ error: "This hub was built without it." }, 404);
    return c.body(await deps.boxProgram(), 200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
    });
  });

  // ── Signing in ──────────────────────────────────────────────────────────────────────────────

  async function setSession(c: HubContext, session: Pick<Session, "login" | "token">) {
    setCookie(c, SESSION_COOKIE, await sealSession(session, config.sessionSecret), {
      ...cookie,
      maxAge: SESSION_SECONDS,
    });
  }

  const isAllowed = (login: string) => login.toLowerCase() === config.allowedLogin.toLowerCase();

  async function currentSession(c: HubContext): Promise<Session | null> {
    const value = getCookie(c, SESSION_COOKIE);
    const session = value ? await openSession(value, config.sessionSecret) : null;
    return session && isAllowed(session.login) ? session : null;
  }

  app.get("/auth/login", (c) => {
    const state = randomBytes(24).toString("base64url");
    const verifier = randomBytes(48).toString("base64url");
    const next = Buffer.from(safePath(c.req.query("next"))).toString("base64url");
    setCookie(c, LOGIN_COOKIE, `${state}.${verifier}.${next}`, { ...cookie, maxAge: 600 });
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    return c.redirect(github.authorizeUrl({ state, challenge, redirectUri }));
  });

  app.get("/auth/callback", async (c) => {
    const [state, verifier, next] = (getCookie(c, LOGIN_COOKIE) ?? "").split(".");
    deleteCookie(c, LOGIN_COOKIE, cookie);
    const code = c.req.query("code");
    if (!code || !state || !verifier || c.req.query("state") !== state) {
      return c.redirect("/?sign_in=expired");
    }
    let session: Pick<Session, "login" | "token">;
    try {
      const token = await github.exchangeCode({ code, verifier, redirectUri });
      session = { token, login: await github.login(token) };
    } catch (error) {
      log(`Sign-in failed: ${describe(error)}`);
      return c.redirect("/?sign_in=failed");
    }
    if (!isAllowed(session.login)) {
      log(`Refused a sign-in by @${session.login}`);
      return c.redirect("/?sign_in=refused");
    }
    await setSession(c, session);
    return c.redirect(safePath(Buffer.from(next ?? "", "base64url").toString("utf8")));
  });

  // ── The page's API ──────────────────────────────────────────────────────────────────────────

  const api = new Hono<Env>();

  api.use(bodyLimit({ maxSize: MAX_API_BYTES }), async (c, next) => {
    c.header("cache-control", "no-store");
    // Another site can make a browser send a form here, but not this header.
    if (c.req.method !== "GET" && c.req.header("x-hub") !== "1") {
      throw new Problem(403, "That request didn't come from the hub's page.");
    }
    const session = await currentSession(c);
    if (!session) throw new Problem(401, "Sign in to use the hub.", "sign_in");
    c.set("session", session);
    await next();
  });

  const read = async (c: HubContext): Promise<Json> => {
    const body: unknown = await c.req.json().catch(() => null);
    if (!isObject(body)) throw new Problem(400, "The body isn't JSON.");
    return body;
  };
  const channelId = (c: HubContext): string => {
    const id = c.req.param("id") ?? "";
    if (!store.target(id)) throw new Problem(404, "That channel is gone.");
    return id;
  };
  const view = (id: string) => {
    const channel = store.channel(id);
    if (!channel) throw new Problem(404, "That channel is gone.");
    return channel;
  };
  const nameFrom = (value: unknown, fallback: string): string => {
    const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
    return shorten(name || fallback, 80);
  };

  const agentFrom = (value: unknown): string => {
    if (typeof value === "string" && isAgentName(value)) return value;
    throw new Problem(400, "An agent's name has small letters, digits and hyphens, 40 at most.");
  };

  api.get("/me", async (c) => {
    const session = c.get("session");
    if (Date.now() - session.issuedAt > SESSION_RENEW_MS) await setSession(c, session);
    return c.json({
      login: session.login,
      sockudo: sockudoFor(PAGE_CHANNEL),
      devNull: config.devNull !== null,
    } satisfies MeView);
  });

  api.post("/sign-out", (c) => {
    deleteCookie(c, SESSION_COOKIE, cookie);
    return c.json({});
  });

  api.post("/sockudo/auth", async (c) => {
    const { socketId, channel } = await read(c);
    if (!config.sockudo || channel !== PAGE_CHANNEL) throw new Problem(403, "Not that channel.");
    if (!isSocketId(socketId)) throw new Problem(400, "That isn't a socket ID.");
    return c.json({ auth: signSubscription(config.sockudo, socketId, channel) });
  });

  api.get("/state", (c) => c.json(store.state()));

  /** Asked for when the page opens. It answers at once, and news shows up as it comes in. */
  api.post("/catch-up", async (c) => {
    const { token } = c.get("session");
    courier.postWaiting(token);
    void courier.getPasses(token);
    await courier.catchUp(token, CATCH_UP_AGE_MS);
    return c.json({});
  });

  api.post("/channels", async (c) => {
    const body = await read(c);
    const ref = parseThreadRef(typeof body["link"] === "string" ? body["link"] : "");
    if (!ref) {
      const other = deps.devNull ? ", or to a commit on dev-null.sh" : "";
      throw new Problem(400, `Paste a link to a GitHub issue or pull request${other}.`);
    }
    const existing = store.findChannel(ref);
    if (existing) return c.json({ id: existing, created: false });

    // Reading all of it first means that a wrong link leaves no empty channel behind.
    const { token } = c.get("session");
    if (ref.source === "devnull" && !deps.devNull) {
      throw new Problem(400, "This hub isn't connected to dev-null.sh.");
    }
    const { thread } =
      ref.source === "devnull"
        ? await deps.devNull!.fetchThread(ref.root)
        : await github.fetchThread(token, ref.repo, ref.number, Date.now());
    const name = nameFrom(body["name"], thread.title || threadLabel(thread));
    const channel = store.createChannel(thread, name);
    try {
      await courier.sync(channel.id, token, true);
      store.markAllRead(channel.id);
    } catch (error) {
      if (channel.created) store.removeChannel(channel.id);
      throw error;
    }
    signal.changed();
    return c.json(channel, channel.created ? 201 : 200);
  });

  api.get("/channels/:id", (c) => c.json(view(channelId(c))));

  api.patch("/channels/:id", async (c) => {
    const id = channelId(c);
    const body = await read(c);
    if (body["name"] !== undefined) {
      const name = nameFrom(body["name"], "");
      if (name === "") throw new Problem(400, "A channel needs a name.");
      store.rename(id, name);
    }
    const agent = body["agent"];
    if (agent !== undefined) {
      store.setAgent(id, agent === null ? null : agentFrom(agent));
      if (agent !== null) void courier.getPass(id, c.get("session").token);
    }
    if (body["status"] === "open" || body["status"] === "done") store.setStatus(id, body["status"]);
    signal.changed();
    return c.json(view(id));
  });

  api.delete("/channels/:id", (c) => {
    store.removeChannel(channelId(c));
    signal.changed();
    return c.json({});
  });

  api.post("/channels/:id/read", async (c) => {
    const id = channelId(c);
    const upTo = (await read(c))["upTo"];
    if (typeof upTo !== "number" || !Number.isSafeInteger(upTo)) {
      throw new Problem(400, "upTo must be a message's number.");
    }
    if (store.markRead(id, upTo)) signal.changed();
    return c.json({});
  });

  api.post("/channels/:id/sync", async (c) => {
    const id = channelId(c);
    await courier.sync(id, c.get("session").token, c.req.query("whole") === "1");
    return c.json(view(id));
  });

  /** Saves the message, answers, and posts it to GitHub after that. */
  api.post("/channels/:id/messages", async (c) => {
    const channel = channelId(c);
    const { id, body } = await read(c);
    if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id)) {
      throw new Problem(400, "The message needs an ID.");
    }
    if (typeof body !== "string" || body.trim() === "") {
      throw new Problem(400, "Write something first.");
    }
    if (body.length > MAX_COMMENT_LENGTH) {
      throw new Problem(400, "GitHub takes 65,536 characters at most.");
    }
    if (store.target(channel)?.source === "devnull") {
      throw new Problem(400, "The hub can't write as you on dev-null.sh. Answer on the site.");
    }
    if (store.enqueue(channel, id, body.trimEnd()) === "conflict") {
      throw new Problem(409, "That ID belongs to another message.");
    }
    signal.changed();
    void courier.post(id, c.get("session").token);
    return c.json(view(channel), 202);
  });

  api.post("/outbox/:id/retry", (c) => {
    const row = store.outboxRow(c.req.param("id"));
    if (!row) throw new Problem(404, "That message is gone.");
    void courier.retry(row.id, c.get("session").token);
    return c.json({}, 202);
  });

  api.delete("/outbox/:id", (c) => {
    if (!store.discard(c.req.param("id"))) {
      throw new Problem(409, "That message is on its way, or already sent.");
    }
    signal.changed();
    return c.json({});
  });

  /** What waits behind a code, for this person to recognize. */
  const pairingFrom = (c: HubContext): Pairing => {
    const code = readCode(c.req.param("code") ?? "");
    const pairing = code === null ? null : store.pairings.find(code);
    if (!pairing) {
      throw new Problem(404, "Nothing waits with that code. A code works once, for ten minutes.");
    }
    return pairing;
  };

  api.get("/pairings/:code", (c) => {
    const { code, kind, box: computer, folder, askedAt } = pairingFrom(c);
    return c.json({ code, kind, box: computer, folder, askedAt } satisfies PairingView);
  });

  api.post("/pairings/:code", async (c) => {
    const { code, kind, box: computer } = pairingFrom(c);
    const body = await read(c);
    const ended = () => new Problem(404, "That code has ended. Ask for a new one.");
    if (kind === "box") {
      const outcome = store.approveBox(code, nameFrom(body["name"], computer));
      if (outcome === "name taken") throw new Problem(409, "Another box has that name already.");
      if (outcome === "gone") throw ended();
    } else {
      const channel = typeof body["channel"] === "string" ? body["channel"] : "";
      if (!store.target(channel)) throw new Problem(400, "Choose a channel.");
      if (!store.approveSession(code, channel, agentFrom(body["agent"]))) throw ended();
      void courier.getPass(channel, c.get("session").token);
    }
    signal.changed();
    line.ring();
    return c.json({}, 201);
  });

  /** Calls an agent again, for when the last call seems to have led nowhere. */
  api.post("/agents/:name/wake", (c) => {
    const agent = store.doorbell.find(c.req.param("name"));
    if (agent === null) throw new Problem(404, "The hub doesn't know that agent.");
    store.doorbell.ringAgent(agent);
    signal.changed();
    return c.json({}, 202);
  });

  /** Ends a pairing. Nothing else does, apart from another session that takes the name. */
  api.delete("/agents/:name/session", (c) => {
    if (!store.doorbell.unpair(c.req.param("name"))) {
      throw new Problem(404, "No session is paired under that name.");
    }
    signal.changed();
    line.ring();
    return c.json({});
  });

  api.get("/keys", (c) => c.json(store.doorbell.keys()));

  api.post("/keys", async (c) => {
    const body = await read(c);
    const name = nameFrom(body["name"], "Claude");
    const made = store.doorbell.createKey("connector", name);
    if (!made) throw new Problem(409, `There is a key named ${name} already.`);
    signal.changed();
    return c.json({ id: made.id, key: showOnce(made.key) } satisfies NewKeyView, 201);
  });

  api.delete("/keys/:id", (c) => {
    if (!store.doorbell.removeKey(Number(c.req.param("id")))) {
      throw new Problem(404, "That key is gone already.");
    }
    signal.changed();
    return c.json({});
  });

  api.all("/*", () => {
    throw new Problem(404, "The hub has no such address.");
  });

  app.route("/api", api);
  if (deps.page) app.use(deps.page);
  return app;
}

function problemView(problem: Problem): ErrorView {
  return problem.code ? { error: problem.message, code: problem.code } : { error: problem.message };
}
