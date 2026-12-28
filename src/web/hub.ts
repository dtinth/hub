/**
 * What the page knows, and how it stays current.
 *
 * It asks the hub once a minute. A Sockudo signal, a return to the tab and the person's own actions
 * only make the next question come sooner, so nothing depends on them.
 */
import { atom } from "nanostores";
import type {
  ChannelView,
  KeyView,
  MeView,
  NewKeyView,
  PairingView,
  StateView,
} from "../shared/types.ts";
import { ApiError, call, UnreachableError } from "./api.ts";
import { type Live, startLive } from "./live.ts";
import { $route, openPath } from "./route.ts";
import { load, save } from "./storage.ts";

export const CHECK_MS = 60_000;
/** While a message is on its way to GitHub, its state is worth asking for more often. */
const CHECK_SENDING_MS = 1500;
const CHECK_UNREACHABLE_MS = 5000;

/** `unknown` until the first answer. */
export const $me = atom<MeView | "unknown" | "signed_out">("unknown");
export const $state = atom<StateView | null>(null);
export const $channel = atom<ChannelView | null>(null);
/** Loaded while the connections are on screen. */
export const $keys = atom<KeyView[] | null>(null);
/** What waits behind the code on screen, or why nothing does. */
export const $pairing = atom<PairingView | { problem: string } | null>(null);
/** Set when the open channel can't be shown. */
export const $channelProblem = atom<string | null>(null);
export const $reachable = atom(true);
/** GitHub no longer takes the sign-in. Reading still works, sending doesn't. */
export const $gitHubSignedOut = atom(false);
export const $live = atom<"off" | "connecting" | "on">("off");

// ── Messages that the hub hasn't got yet ──────────────────────────────────────────────────────

/** A message that this device keeps until the hub has saved it. */
export interface Unsaved {
  id: string;
  channelId: string;
  body: string;
  createdAt: number;
  /** Set when the hub refused it. Without it, the page keeps trying. */
  error: string | null;
}

const UNSAVED_KEY = "hub-unsaved";

export const $unsaved = atom<Unsaved[]>(load<Unsaved[]>(UNSAVED_KEY, []));
$unsaved.listen((list) => save(UNSAVED_KEY, list));

let flushing: Promise<void> | null = null;

/** Hands the kept messages to the hub, one at a time and in order. */
function flushUnsaved(): Promise<void> {
  flushing ??= (async () => {
    for (;;) {
      const next = $unsaved.get().find((message) => message.error === null);
      if (!next) return;
      try {
        const view = await call<ChannelView>("POST", `/channels/${next.channelId}/messages`, {
          id: next.id,
          body: next.body,
        });
        $unsaved.set($unsaved.get().filter((message) => message.id !== next.id));
        showChannel(view);
      } catch (error) {
        if (noteProblem(error) !== "refused") return;
        const reason = error instanceof Error ? error.message : String(error);
        $unsaved.set(
          $unsaved
            .get()
            .map((message) => (message.id === next.id ? { ...message, error: reason } : message)),
        );
      }
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

export function send(channelId: string, body: string): void {
  const message = { id: crypto.randomUUID(), channelId, body, createdAt: Date.now(), error: null };
  $unsaved.set([...$unsaved.get(), message]);
  void flushUnsaved().then(check);
}

export function retryUnsaved(id: string): void {
  $unsaved.set(
    $unsaved.get().map((message) => (message.id === id ? { ...message, error: null } : message)),
  );
  void flushUnsaved().then(check);
}

export function dropUnsaved(id: string): void {
  $unsaved.set($unsaved.get().filter((message) => message.id !== id));
}

// ── Asking what's new ─────────────────────────────────────────────────────────────────────────

/** Sorts out what a failed call means for the whole page. */
function noteProblem(error: unknown): "unreachable" | "signed_out" | "refused" {
  if (error instanceof UnreachableError) {
    $reachable.set(false);
    return "unreachable";
  }
  if (error instanceof ApiError && error.code === "sign_in") {
    // The hub's own sign-in is gone only if it says so for its own data too.
    if (error.message.startsWith("GitHub")) $gitHubSignedOut.set(true);
    else $me.set("signed_out");
    return "signed_out";
  }
  $reachable.set(true);
  return "refused";
}

function showChannel(view: ChannelView): void {
  const route = $route.get();
  if (route.screen !== "channel" || route.id !== view.channel.id) return;
  $channel.set(view);
  $channelProblem.set(null);
}

let running: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let live: Live | null = null;

/** Asks the hub for everything on screen. A call during a check runs one more after it. */
export function check(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await checkOnce();
    } while (again);
  })().finally(() => {
    running = null;
    plan();
  });
  return running;
}

async function checkOnce(): Promise<void> {
  const route = $route.get();
  try {
    const [state] = await Promise.all([
      call<StateView>("GET", "/state"),
      route.screen === "channel" ? loadChannel(route.id) : null,
      route.screen === "connections" ? loadKeys() : null,
      route.screen === "pair" && route.code !== null ? loadPairing(route.code) : null,
    ]);
    $state.set(state);
    $reachable.set(true);
    live?.heal();
  } catch (error) {
    noteProblem(error);
    return;
  }
  if ($unsaved.get().some((message) => message.error === null)) await flushUnsaved();
}

async function loadKeys(): Promise<void> {
  $keys.set(await call<KeyView[]>("GET", "/keys"));
}

async function loadPairing(code: string): Promise<void> {
  const shown = await call<PairingView>("GET", `/pairings/${code}`).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return { problem: error.message };
    throw error;
  });
  const route = $route.get();
  if (route.screen === "pair" && route.code === code) $pairing.set(shown);
}

async function loadChannel(id: string): Promise<void> {
  try {
    showChannel(await call<ChannelView>("GET", `/channels/${id}`));
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    const route = $route.get();
    if (route.screen === "channel" && route.id === id) $channelProblem.set(error.message);
  }
}

function plan(): void {
  clearTimeout(timer);
  if (document.visibilityState === "hidden" || typeof $me.get() === "string") return;
  const sending = $channel.get()?.outbox.some((m) => m.state === "queued" || m.state === "sending");
  const wait = !$reachable.get() ? CHECK_UNREACHABLE_MS : sending ? CHECK_SENDING_MS : CHECK_MS;
  timer = setTimeout(() => {
    // claw and the bridge forward what happens where they can see it. For other repositories, the
    // open channel asks GitHub itself.
    if (wait === CHECK_MS) void refreshFromSite();
    void check();
  }, wait);
}

/** Has the hub ask the site about the open channel. */
export async function refreshFromSite(whole = false): Promise<void> {
  const route = $route.get();
  if (route.screen !== "channel" || $gitHubSignedOut.get()) return;
  try {
    showChannel(
      await call<ChannelView>("POST", `/channels/${route.id}/sync${whole ? "?whole=1" : ""}`),
    );
  } catch (error) {
    noteProblem(error);
    if (whole) throw error;
  }
}

async function catchUp(): Promise<void> {
  try {
    await call("POST", "/catch-up");
  } catch (error) {
    noteProblem(error);
  }
  void check();
}

/** Starts everything. Returns what stops it. */
export function start(): () => void {
  let stopped = false;
  const signIn = async (): Promise<void> => {
    try {
      const me = await call<MeView>("GET", "/me");
      if (stopped) return;
      $me.set(me);
      $reachable.set(true);
      if (me.sockudo) live = startLive(me.sockudo, { onNews: () => void check(), $live });
      await check();
      void catchUp();
    } catch (error) {
      if (noteProblem(error) === "unreachable" && !stopped) setTimeout(() => void signIn(), 5000);
    }
  };
  void signIn();

  const wake = () => {
    if (document.visibilityState !== "visible" || typeof $me.get() === "string") return;
    void check();
    void catchUp();
  };
  document.addEventListener("visibilitychange", wake);
  addEventListener("online", wake);
  const unlisten = $route.listen((route) => {
    if (route.screen !== "channel" || $channel.get()?.channel.id !== route.id) $channel.set(null);
    $channelProblem.set(null);
    $pairing.set(null);
    if (typeof $me.get() === "string") return;
    void check();
    if (route.screen === "channel") void refreshFromSite();
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
    live?.stop();
    live = null;
    unlisten();
    document.removeEventListener("visibilitychange", wake);
    removeEventListener("online", wake);
  };
}

// ── Actions ───────────────────────────────────────────────────────────────────────────────────

/** Runs an action and passes its problem on, so the control that started it can show it. */
async function act<T>(method: string, path: string, body?: unknown): Promise<T> {
  try {
    const result = await call<T>(method, path, body);
    $reachable.set(true);
    return result;
  } catch (error) {
    noteProblem(error);
    throw error;
  }
}

export async function createChannel(link: string, name: string): Promise<void> {
  const { id } = await act<{ id: string }>("POST", "/channels", { link, name });
  openPath(`/c/${id}`, $route.get().screen === "thread");
}

export async function changeChannel(
  id: string,
  change: { name?: string; status?: "open" | "done"; agent?: string | null },
): Promise<void> {
  showChannel(await act<ChannelView>("PATCH", `/channels/${id}`, change));
  await check();
}

export async function removeChannel(id: string): Promise<void> {
  await act("DELETE", `/channels/${id}`);
  openPath("/", true);
}

export async function wakeAgent(name: string): Promise<void> {
  await act("POST", `/agents/${name}/wake`);
  await check();
}

export async function unpairAgent(name: string): Promise<void> {
  await act("DELETE", `/agents/${name}/session`);
  await check();
}

export async function approveSession(code: string, channel: string, agent: string): Promise<void> {
  await act("POST", `/pairings/${code}`, { channel, agent });
  openPath(`/c/${channel}`, true);
}

export async function approveBox(code: string, name: string): Promise<void> {
  await act("POST", `/pairings/${code}`, { name });
  openPath("/connections", true);
}

export async function createKey(name: string): Promise<NewKeyView> {
  const made = await act<NewKeyView>("POST", "/keys", { name });
  await check();
  return made;
}

export async function removeKey(id: number): Promise<void> {
  await act("DELETE", `/keys/${id}`);
  await check();
}

export async function markRead(id: string, upTo: number): Promise<void> {
  try {
    await call("POST", `/channels/${id}/read`, { upTo });
  } catch {
    // Not worth a word: the next check tries again.
  }
  void check();
}

export async function retryOutbox(id: string): Promise<void> {
  await act("POST", `/outbox/${id}/retry`);
  void check();
}

export async function discardOutbox(id: string): Promise<void> {
  await act("DELETE", `/outbox/${id}`);
  void check();
}

export async function signOut(): Promise<void> {
  await act("POST", "/sign-out");
  location.assign("/");
}
