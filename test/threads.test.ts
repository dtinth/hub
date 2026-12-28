import { describe, expect, test } from "vite-plus/test";
import { isSameThread, parseThreadRef, threadLabel } from "../src/shared/threads.ts";

const issue = (repo: string, number: number) => ({ source: "github", repo, number });
const ID = "019b0000-0000-7000-8000-0000000abcde";
const commit = { source: "devnull", root: ID } as const;

describe("a link to a conversation", () => {
  test.each([
    ["https://github.com/dtinth/claw/issues/5", issue("dtinth/claw", 5)],
    [" https://github.com/dtinth/claw/pull/7/files#diff-1 ", issue("dtinth/claw", 7)],
    ["https://claw.dt.in.th/dtinth/claw/issues/5", issue("dtinth/claw", 5)],
    ["/dtinth/claw/issues/5", issue("dtinth/claw", 5)],
    ["dtinth/dt.in.th#12", issue("dtinth/dt.in.th", 12)],
    [`https://dev-null.sh/@dtinth/commits/${ID}`, commit],
    [`https://dev-null.sh/@dtinth/commits/${ID.toUpperCase()}?x=1`, commit],
    [`/@some.one-else/commits/${ID}`, commit],
    [ID, commit],
    ["https://dev-null.sh/@dtinth", null],
    ["https://dev-null.sh/@dtinth/commits/00abcde", null],
    [`https://dev-null.sh/@dtinth/commits/${ID}0`, null],
    ["https://github.com/dtinth/claw", null],
    ["https://github.com/../claw/issues/5", null],
    ["dtinth/claw#0", null],
    ["hello", null],
  ])("%j", (input, expected) => {
    expect(parseThreadRef(input)).toEqual(expected);
  });
});

test("two ways to write one thread are the same thread", () => {
  const ref = parseThreadRef("DTINTH/claw#5")!;
  expect(isSameThread(ref, parseThreadRef("dtinth/claw#5")!)).toBe(true);
  expect(isSameThread(ref, parseThreadRef("dtinth/claw#6")!)).toBe(false);
  expect(isSameThread(ref, commit)).toBe(false);
  expect(threadLabel(commit)).toBe("dev-null.sh 00abcde");
});
