import { describe, expect, test } from "vite-plus/test";
import {
  excerpt,
  mentions,
  parseQuickReplies,
  parseThreadRef,
  sameText,
  shorten,
} from "../src/shared/text.ts";

describe("mentions", () => {
  test.each([
    ["@dtinth ready for review", true],
    ["Done.\n\ncc @DTINTH.", true],
    ["（@dtinth）", true],
    ["คุณ @dtinth ช่วยดูหน่อย", true],
    ["posted by @dtinth-claw", false],
    ["mail me@dtinth or x/@dtinth", false],
    ["see @dtinth/team", false],
    ["`@dtinth` in code", false],
    ["``a ` @dtinth`` in code", false],
    ["```\n@dtinth\n```", false],
    ["~~~js\n@dtinth\n~~~\nbye", false],
    ["```\nleft open\n@dtinth", false],
    ["```\ncode\n```\n@dtinth look", true],
    ["> @dtinth said this\n\nI agree", false],
    ["<!-- @dtinth -->", false],
    ["nobody", false],
  ])("%j → %s", (body, expected) => {
    expect(mentions(body, "dtinth")).toBe(expected);
  });
});

test("quick replies come from claw's hidden block", () => {
  const body = "Which one?\n\n<!--\nSuggested quick replies:\n- (A)\n- As you recommend\n-->";
  expect(parseQuickReplies(body)).toEqual(["(A)", "As you recommend"]);
  expect(parseQuickReplies("- (A)")).toEqual([]);
});

test("an excerpt is one plain line", () => {
  expect(excerpt("## ■ **Done**\n\n- [PR 7](https://x.test) `merged`\n<!-- x -->")).toBe(
    "■ Done PR 7 merged",
  );
  expect(excerpt("&nbsp; &nbsp; → snake_case stays")).toBe("→ snake_case stays");
});

test("shortening keeps Thai vowels with their letters", () => {
  expect(shorten("กี่กี่กี่", 9)).toBe("กี่กี่กี่");
  expect(shorten("กี่กี่กี่กี่", 3)).toBe("กี่กี่…");
});

test("line ends don't make two texts different", () => {
  expect(sameText("a\r\nb\n", "a\nb")).toBe(true);
  expect(sameText("a b", "a\nb")).toBe(false);
});

test.each([
  ["https://github.com/dtinth/claw/issues/5", { repo: "dtinth/claw", number: 5 }],
  [" https://github.com/dtinth/claw/pull/7/files#diff-1 ", { repo: "dtinth/claw", number: 7 }],
  ["https://claw.dt.in.th/dtinth/claw/issues/5", { repo: "dtinth/claw", number: 5 }],
  ["/dtinth/claw/issues/5", { repo: "dtinth/claw", number: 5 }],
  ["dtinth/dt.in.th#12", { repo: "dtinth/dt.in.th", number: 12 }],
  ["https://github.com/dtinth/claw", null],
  ["https://github.com/../claw/issues/5", null],
  ["dtinth/claw#0", null],
  ["hello", null],
])("parseThreadRef(%j)", (input, expected) => {
  expect(parseThreadRef(input)).toEqual(expected);
});
