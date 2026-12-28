/** Reads what the program on a box says, which is trusted no further than its key goes. */
import { isBoxName } from "../shared/agents.ts";
import type { BoxReport, Done } from "../shared/calls.ts";
import { isObject, stringOr } from "./unknown.ts";

const PROBLEM_LENGTH = 300;
const MOST_DONE = 1000;

export function readBoxReport(value: unknown): BoxReport | null {
  if (!isObject(value)) return null;
  const host = stringOr(value["host"]);
  const ends = value["signInEndsAt"];
  const done = value["done"];
  if (!isBoxName(host) || !Array.isArray(done) || done.length > MOST_DONE) return null;
  return {
    host,
    cloud: value["cloud"] === true,
    signedIn: typeof value["signedIn"] === "boolean" ? value["signedIn"] : null,
    signInEndsAt: typeof ends === "number" && Number.isSafeInteger(ends) ? ends : null,
    wantsCalls: value["wantsCalls"] !== false,
    done: done.flatMap(readDone),
  };
}

/** Leaves out what it can't read. The hub gives that call out again later. */
export function readDone(value: unknown): Done[] {
  if (!isObject(value) || typeof value["id"] !== "string") return [];
  const { id, result } = value;
  if (result === "rung") return [{ id, result }];
  if (result !== "later" && result !== "failed") return [];
  const problem = stringOr(value["problem"]).slice(0, PROBLEM_LENGTH).trim();
  return [{ id, result, problem: problem || "It didn't say why." }];
}
