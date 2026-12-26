/** Serves the built page, and the page itself for any address that isn't a file. */
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import type { MiddlewareHandler } from "hono";
import type { Config } from "./config.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".map": "application/json",
};

export function contentSecurityPolicy(config: Pick<Config, "sockudo">): string {
  const connect = ["'self'"];
  if (config.sockudo) connect.push(config.sockudo.url.replace(/^http/, "ws"));
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    // Comments hold pictures from anywhere. The page itself decides whose may load.
    "img-src 'self' https: data:",
    "media-src https:",
    `connect-src ${connect.join(" ")}`,
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function servePage(folder: string, config: Pick<Config, "sockudo">): MiddlewareHandler {
  const policy = contentSecurityPolicy(config);
  const load = (path: string) => readFile(join(folder, path)).catch(() => null);
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    let path: string;
    try {
      path = normalize(decodeURIComponent(c.req.path));
    } catch {
      return next();
    }
    const type = TYPES[extname(path)];
    const inside = !path.split(sep).includes("..");
    const file = type && inside && path !== "/index.html" ? await load(path) : null;
    if (type && file) {
      const forGood = path.startsWith("/assets/");
      return c.body(new Uint8Array(file), 200, {
        "content-type": type,
        "cache-control": forGood ? "public, max-age=31536000, immutable" : "no-cache",
      });
    }
    // An old page asks for files that a deploy replaced. The page in their place would confuse it.
    if (path.startsWith("/assets/")) return next();
    const page = await load("index.html");
    if (!page) return next();
    return c.body(new Uint8Array(page), 200, {
      "content-type": TYPES[".html"]!,
      "cache-control": "no-cache",
      "content-security-policy": policy,
    });
  };
}
