import { createHmac, timingSafeEqual } from "node:crypto";
import type { Secret } from "./secret.ts";

/** Checks `x-hub-signature-256`, which claw makes the same way as GitHub. */
export function verifySignature(secret: Secret, body: Buffer, header: string | undefined): boolean {
  const digest = createHmac("sha256", secret.reveal()).update(body).digest("hex");
  const expected = Buffer.from(`sha256=${digest}`);
  const received = Buffer.from(header ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}
