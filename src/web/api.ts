/** Talks to the hub's own API. */
import type { ErrorView } from "../shared/types.ts";

/** The hub answered, and the answer is no. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorView["code"];
  constructor(status: number, message: string, code: ErrorView["code"]) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** The hub can't be reached, as during a deploy. Trying again later may work. */
export class UnreachableError extends Error {}

const TIMEOUT_MS = 30_000;

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        "x-hub": "1",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch {
    throw new UnreachableError("The hub isn't answering.");
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // The hub always answers in JSON, so this came from the proxy in front of it.
    throw new UnreachableError("The hub isn't answering.");
  }
  if (response.ok) return data as T;
  const problem = data as Partial<ErrorView>;
  throw new ApiError(response.status, problem.error ?? "The hub said no.", problem.code);
}
