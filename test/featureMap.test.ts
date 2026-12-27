import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { OUTBOX_MOVES, statesBefore } from "../src/shared/outbox.ts";
import { WAKE_MOVES } from "../src/shared/wake.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const titlesIn = (folder: string) =>
  readdirSync(new URL(`../${folder}`, import.meta.url))
    .filter((name) => /\.(test|spec)\.tsx?$/.test(name))
    .flatMap((name) => [...read(`${folder}/${name}`).matchAll(/\btest\(\s*"((?:[^"\\]|\\.)+)"/g)])
    .map((match) => match[1]!);

const map = read("docs/feature-map.md");
const named = [...map.matchAll(/^\|(.*)\|$/gm)].flatMap(([, row]) =>
  [...(row!.split("|").at(-1) ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]!),
);

test("every test that the feature map names exists", () => {
  const titles = new Set([...titlesIn("test"), ...titlesIn("e2e")]);
  expect(named.length).toBeGreaterThan(30);
  expect(named.filter((name) => !titles.has(name))).toEqual([]);
});

test("every browser test proves a feature on the map", () => {
  expect(titlesIn("e2e").filter((title) => !named.includes(title))).toEqual([]);
});

test("every feature on the map has a test", () => {
  const rows = [...map.matchAll(/^\| (?!Feature|---)(.*) \|$/gm)].map((match) => match[1]!);
  expect(rows.filter((row) => !/"[^"]+"\s*$/.test(row))).toEqual([]);
});

describe("the drawings are the code's own tables", () => {
  const drawings = [...read("docs/states.md").matchAll(/```mermaid\n([\s\S]*?)```/g)].map((match) =>
    [...match[1]!.matchAll(/^ {2}(\w+) --> (\w+)$/gm)].map(([, from, to]) => `${from} ${to}`),
  );
  const real = (moves: Record<string, readonly string[]>) =>
    Object.entries(moves).flatMap(([from, next]) => next.map((to) => `${from} ${to}`));

  test("the drawing of the outbox is the code's own table", () => {
    expect(drawings[0]!.toSorted()).toEqual(real(OUTBOX_MOVES).toSorted());
    expect(statesBefore("queued")).toEqual(["sending", "unsure", "failed"]);
  });

  test("the drawing of a wake-up is the code's own table", () => {
    expect(drawings[1]!.toSorted()).toEqual(real(WAKE_MOVES).toSorted());
  });
});
