/**
 * Keys that let something other than this person's browser in: Claude as a connector, the program on
 * a box, and the mod in a session.
 *
 * A key never expires, because a pairing must outlast any sign-in. It ends when it is removed on the
 * page. The hub keeps only a hash, so a copy of its file lets nobody in.
 */
import { createHash, randomBytes } from "node:crypto";
import { Secret } from "./secret.ts";

/** 256 random bits need no slow hash: there is nothing to guess. */
export function hashKey(key: Secret): string {
  return createHash("sha256").update(key.reveal()).digest("hex");
}

export function newKey(): Secret {
  return new Secret(`hub_${randomBytes(32).toString("base64url")}`);
}

/** For the one answer that shows a new key to the person who made it. */
export function showOnce(key: Secret): string {
  return key.reveal();
}

export function bearer(header: string | undefined): Secret | null {
  const token = header?.match(/^Bearer +(\S+)$/i)?.[1];
  return token === undefined ? null : new Secret(token);
}
