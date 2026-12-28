/** The program for each box. It passes the hub's calls on to Claude sessions. */
import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isBoxName } from "../shared/agents.ts";
import { CODE_FOR_MS } from "../shared/sessions.ts";
import { Box } from "./box.ts";
import { createClaude } from "./claude.ts";
import { askToPair, createHub, NotPaired } from "./hub.ts";
import { createListener } from "./listener.ts";
import { createRunner } from "./process.ts";
import { hubAddress, readSettings, serviceUnit, settingsPath, writeSettings } from "./settings.ts";

const HELP = `Wakes Claude sessions on this computer, and in the cloud, when you write in the hub.

  node hub-box.mjs setup [address]   pairs this box with your hub
  node hub-box.mjs run               wakes sessions until you stop it
  node hub-box.mjs service           prints a service for systemd that keeps it running

HUB_BOX_CLAUDE names the claude command, if it isn't on the PATH.`;

/** How often setup looks whether the code was approved. */
const LOOK_EVERY_MS = 2000;

const path = settingsPath();
const { run, runInTerminal } = createRunner(process.env["HUB_BOX_CLAUDE"] || "claude");
const claude = createClaude(run, runInTerminal);

class Stop extends Error {}

function thisHost(): string {
  const host = hostname();
  if (!isBoxName(host)) throw new Stop(`This computer's name can't be used: ${host}`);
  return host;
}

async function setup(typed: string | undefined): Promise<void> {
  const host = thisHost();
  const before = readSettings(path);
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  let url: string | null;
  let cloud: boolean;
  try {
    url = hubAddress(typed ?? (await ask.question("The hub's address: ")).trim());
    if (!url) throw new Stop("That isn't an address that starts with https://.");
    const answer = await ask.question("Wake sessions in the cloud from here too? (Y/n) ");
    cloud = !/^n/i.test(answer.trim());
  } finally {
    ask.close();
  }
  const { signedIn, endsAt } = await claude.signIn();
  /** Whether the hub takes this token. */
  const isIn = async (key: string): Promise<boolean> => {
    const report = { host, cloud, signedIn, signInEndsAt: endsAt, wantsCalls: false, done: [] };
    try {
      await createHub(url, key).ask(report);
      return true;
    } catch (error) {
      if (error instanceof NotPaired) return false;
      throw error;
    }
  };
  let key = before?.url === url ? before.key : null;
  if (key === null || !(await isIn(key))) {
    const offer = await askToPair(url, host);
    key = offer.token;
    console.log(`\nOpen ${url}/pair/${offer.code}`);
    console.log(`Check that it says ${offer.code}, and add this box there. Waiting…`);
    const until = Date.now() + CODE_FOR_MS;
    while (!(await isIn(key))) {
      if (Date.now() > until) throw new Stop("The code has ended. Run setup again.");
      await sleep(LOOK_EVERY_MS);
    }
  }
  writeSettings(path, { url, key, cloud });
  console.log(`\nThe hub knows this box as ${host}. The settings are in ${path}.`);
  if (signedIn === null) console.log("But the claude command doesn't answer here.");
  if (signedIn === false) console.log("Claude Code isn't signed in here yet: claude auth login");
  console.log("Next: node hub-box.mjs run, and once that works, node hub-box.mjs service.");
}

function runForever(): void {
  const settings = readSettings(path);
  if (!settings) throw new Stop("Run setup first: node hub-box.mjs setup");
  const host = thisHost();
  const hub = createHub(settings.url, settings.key);
  const listener = createListener({
    authorize: (socketId) => hub.authorize(socketId),
    onSignal: () => void box.ask(),
  });
  const log = (message: string) => console.log(message);
  const box = new Box({ hub, claude, listener, host, cloud: settings.cloud, log });
  box.start();
  console.log(`Waking sessions on ${host}${settings.cloud ? " and in the cloud" : ""}.`);
  const stop = () => void box.stop().then(() => process.exit(0));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

function service(): void {
  const program = fileURLToPath(import.meta.url);
  const search = process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin";
  process.stdout.write(serviceUnit({ node: process.execPath, program, path: search }));
}

try {
  const [command, argument] = process.argv.slice(2);
  if (command === "setup") await setup(argument);
  else if (command === "run") runForever();
  else if (command === "service") service();
  else console.log(HELP);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
