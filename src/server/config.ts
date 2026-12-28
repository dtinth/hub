/** The settings, read from environment variables. Every problem is reported at once. */
import { Secret } from "./secret.ts";

export interface Config {
  /** Where the page is reached, without a trailing slash (`BASE_URL`). */
  baseUrl: string;
  port: number;
  /** The folder that holds hub.db (`DATA_DIR`). Mount a volume here. */
  dataDir: string;
  /** Encrypts the sign-in cookie (`SESSION_SECRET`). Changing it signs everyone out. */
  sessionSecret: Secret;
  /** Signs the events that claw forwards, and what the hub asks of claw (`EVENT_SECRET`). */
  eventSecret: Secret;
  /** Where claw is (`CLAW_URL`), so that it can post what agents answer. */
  clawUrl: string | null;
  /** The only GitHub account that may sign in (`ALLOWED_LOGIN`). */
  allowedLogin: string;
  /** Accounts whose comments count as an agent's (`AGENT_LOGINS`), in lower case. */
  agentLogins: string[];
  /**
   * GitHub Apps through which this person comments by hand (`OWN_APPS`), by slug. A comment in
   * their name through any other app counts as an agent's.
   */
  ownApps: string[];
  github: {
    clientId: string;
    clientSecret: Secret;
    scopes: string;
    apiUrl: string;
    webUrl: string;
  };
  sockudo: SockudoConfig | null;
  /** The way to dev-null.sh. Null when only GitHub is set up. */
  devNull: DevNullConfig | null;
}

export interface DevNullConfig {
  /** Where dev-null-bridge is (`DEVNULL_BRIDGE_URL`). */
  bridgeUrl: string;
  /** Lets the hub read and post there (`DEVNULL_BRIDGE_TOKEN`). */
  token: Secret;
  /** Signs what the bridge forwards (`DEVNULL_BRIDGE_SECRET`). */
  eventSecret: Secret;
}

export interface SockudoConfig {
  appId: string;
  key: string;
  secret: Secret;
  /** The address that browsers connect to (`SOCKUDO_URL`). */
  url: string;
  /** The address that this server posts to (`SOCKUDO_API_URL`), the same one unless set. */
  apiUrl: string;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const problems: string[] = [];
  const optional = (name: string, fallback: string) => env[name]?.trim() || fallback;
  const required = (name: string) => {
    const value = env[name]?.trim() ?? "";
    if (value === "") problems.push(`${name} is required`);
    return value;
  };
  const secret = (name: string) => {
    const value = required(name);
    if (value !== "" && value.length < 32) {
      problems.push(`${name} needs at least 32 characters (try: openssl rand -hex 32)`);
    }
    return new Secret(value);
  };
  const address = (name: string, value: string) => {
    if (value === "") return "";
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:") {
        return url.toString().replace(/\/$/, "");
      }
    } catch {
      // Reported below.
    }
    problems.push(`${name} must be an address that starts with https:// or http://`);
    return "";
  };
  const list = (name: string, fallback: string) =>
    optional(name, fallback)
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item !== "");

  const port = Number(optional("PORT", "8787"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    problems.push("PORT must be a number between 1 and 65535");
  }

  let sockudo: SockudoConfig | null = null;
  const sockudoNames = ["SOCKUDO_URL", "SOCKUDO_APP_ID", "SOCKUDO_APP_KEY", "SOCKUDO_APP_SECRET"];
  if (sockudoNames.some((name) => env[name]?.trim())) {
    const url = address("SOCKUDO_URL", required("SOCKUDO_URL"));
    sockudo = {
      url,
      apiUrl: address("SOCKUDO_API_URL", optional("SOCKUDO_API_URL", url)),
      appId: required("SOCKUDO_APP_ID"),
      key: required("SOCKUDO_APP_KEY"),
      secret: new Secret(required("SOCKUDO_APP_SECRET")),
    };
  }

  let devNull: DevNullConfig | null = null;
  const devNullNames = ["DEVNULL_BRIDGE_URL", "DEVNULL_BRIDGE_TOKEN", "DEVNULL_BRIDGE_SECRET"];
  if (devNullNames.some((name) => env[name]?.trim())) {
    devNull = {
      bridgeUrl: address("DEVNULL_BRIDGE_URL", required("DEVNULL_BRIDGE_URL")),
      token: new Secret(required("DEVNULL_BRIDGE_TOKEN")),
      eventSecret: secret("DEVNULL_BRIDGE_SECRET"),
    };
  }

  const clawUrl = address("CLAW_URL", optional("CLAW_URL", ""));
  const config: Config = {
    baseUrl: address("BASE_URL", required("BASE_URL")),
    port,
    dataDir: optional("DATA_DIR", "./data"),
    sessionSecret: secret("SESSION_SECRET"),
    eventSecret: secret("EVENT_SECRET"),
    clawUrl: clawUrl || null,
    allowedLogin: optional("ALLOWED_LOGIN", "dtinth"),
    agentLogins: list("AGENT_LOGINS", "dtinth-claw[bot]"),
    ownApps: list("OWN_APPS", "dtinth-claw"),
    github: {
      clientId: required("GITHUB_CLIENT_ID"),
      clientSecret: new Secret(required("GITHUB_CLIENT_SECRET")),
      scopes: optional("GITHUB_SCOPES", "public_repo"),
      apiUrl: address("GITHUB_API_URL", optional("GITHUB_API_URL", "https://api.github.com")),
      webUrl: address("GITHUB_WEB_URL", optional("GITHUB_WEB_URL", "https://github.com")),
    },
    sockudo,
    devNull,
  };
  if (problems.length > 0) {
    throw new ConfigError(`The hub can't start:\n- ${problems.join("\n- ")}`);
  }
  return config;
}
