/**
 * The sign-in, kept in an encrypted cookie as claw does it.
 *
 * It carries this person's GitHub token, which is what lets the hub post as them. The server keeps
 * no copy, so a copy of hub.db lets nobody post.
 */
import { createHash } from "node:crypto";
import { EncryptJWT, jwtDecrypt } from "jose";
import { Secret } from "./secret.ts";

export interface Session {
  login: string;
  token: Secret;
  issuedAt: number;
}

/** A sign-in lasts a year from the last visit, so this person rarely has to repeat it. */
export const SESSION_SECONDS = 365 * 24 * 60 * 60;
export const SESSION_RENEW_MS = 24 * 60 * 60_000;

const keyOf = (secret: Secret) =>
  createHash("sha256").update(`hub-session:${secret.reveal()}`).digest();

export async function sealSession(
  session: Pick<Session, "login" | "token">,
  secret: Secret,
): Promise<string> {
  return new EncryptJWT({ login: session.login, token: session.token.reveal() })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_SECONDS}s`)
    .encrypt(keyOf(secret));
}

export async function openSession(cookie: string, secret: Secret): Promise<Session | null> {
  try {
    const { payload } = await jwtDecrypt(cookie, keyOf(secret), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    const { login, token, iat } = payload;
    if (typeof login !== "string" || typeof token !== "string") return null;
    return { login, token: new Secret(token), issuedAt: (iat ?? 0) * 1000 };
  } catch {
    return null;
  }
}
