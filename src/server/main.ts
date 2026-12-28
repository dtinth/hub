/** Starts the hub. */
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createClaw } from "./claw.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { Courier } from "./courier.ts";
import { openDb } from "./db.ts";
import { createDevNull } from "./devnull.ts";
import { createGitHubApi } from "./github.ts";
import { Line } from "./line.ts";
import { servePage } from "./page.ts";
import { createSignal, noSignal } from "./sockudo.ts";
import { Store } from "./store.ts";

function start(): void {
  const config = loadConfig(process.env);
  mkdirSync(config.dataDir, { recursive: true });
  const db = openDb(join(config.dataDir, "hub.db"));
  const signal = config.sockudo ? createSignal(config.sockudo) : noSignal;
  const line = new Line();
  const onCall = () => {
    line.ring();
    signal.calling();
  };
  const store = new Store(db, { me: config.allowedLogin, onCall });
  store.recoverAfterRestart();
  const github = createGitHubApi(config);
  const claw = config.clawUrl === null ? null : createClaw({ ...config, clawUrl: config.clawUrl });
  const devNull = config.devNull && createDevNull({ ...config, ...config.devNull });
  const courier = new Courier({ store, github, signal, claw, devNull });
  // dist/server/main.mjs sits beside the other parts. When run from the source, they are from the
  // last build.
  const built = (part: string) =>
    fileURLToPath(
      new URL(
        import.meta.url.endsWith(".ts") ? `../../dist/${part}` : `../${part}`,
        import.meta.url,
      ),
    );
  const app = createApp({
    config,
    store,
    github,
    signal,
    courier,
    devNull,
    line,
    page: servePage(process.env["WEB_DIR"] ?? built("web"), config),
    boxProgram: () => readFile(built("box/hub-box.mjs"), "utf8"),
  });
  const server = serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, () => {
    console.log(
      `The hub is at ${config.baseUrl} (port ${config.port}), for @${config.allowedLogin}. ` +
        (config.devNull ? `dev-null.sh through ${config.devNull.bridgeUrl}. ` : "") +
        `Live signal: ${config.sockudo ? config.sockudo.url : "off, the page checks every minute"}.`,
    );
  });

  const postAnswers = () => void courier.postAnswers();
  postAnswers();
  setInterval(postAnswers, 60_000).unref();

  // A deploy lets requests and posts to GitHub finish. Docker allows 10 seconds.
  const stop = () => {
    setTimeout(() => process.exit(1), 9000).unref();
    line.close();
    server.close(() => {
      void courier.idle().then(() => {
        db.close();
        process.exit(0);
      });
    });
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

try {
  start();
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
