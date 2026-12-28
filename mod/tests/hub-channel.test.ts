// Runs in Claude Code's own test kit, with `claude plugin test mod`. It shows that the real engine
// loads the mod and calls its hooks. What the mod does in each case is in test/mod.test.ts.
import { expect, mock, test } from "claude-code/testing";

const LINK = "https://github.com/dtinth/hub/issues/2";
const AT = "2026-12-28T00:00:00Z";

test("a message starts a turn, and the answer goes back", async ($, on) => {
  const clock = mock.clock(on);
  mock.store(on, {});
  const comments: unknown[] = [];
  const posted: unknown[] = [];
  const turns: string[] = [];
  on("session.start", () => ({ cwd: "/work" }));
  on("session.id", () => ({ value: "one" }));
  on("command.register", () => ({ value: undefined }));
  on("tool.register", () => ({ value: undefined }));
  on("ui.status", () => ({ value: undefined }));
  on("prompt.submit", ($, e) => {
    turns.push(e.text);
    return { text: e.text };
  });
  on("process.run", ($, e) => {
    const path = e.argv[7];
    if (e.init?.stdin !== undefined) posted.push(JSON.parse(e.init.stdin));
    const answer = path.includes("/comments") ? comments : { updated_at: AT };
    return { value: { exitCode: 0, stdout: JSON.stringify(answer), stderr: "" } };
  });

  await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });
  const tied = await $.command.run({ command: "hub", args: LINK });
  expect(tied.text).toContain("from now on");

  comments.push({
    id: 1,
    user: { login: "dtinth" },
    performed_via_github_app: null,
    body: "Reply with the word mango",
    created_at: AT,
    updated_at: AT,
  });
  await clock.advance(5000);
  expect(turns).toHaveLength(1);
  expect(turns[0]).toContain("Reply with the word mango");

  const answer = await $.tool.call({ tool: "mcp__hub-channel__answer", text: "mango" });
  expect(answer.result).toBe(`Posted on ${LINK}.`);
  expect(posted).toEqual([{ body: "mango" }]);

  // The same comment is still in GitHub's answer, and has to start nothing.
  await clock.advance(15000);
  expect(turns).toHaveLength(1);
});
