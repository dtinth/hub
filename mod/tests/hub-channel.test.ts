// Runs in Claude Code's own test kit, with `claude plugin test mod`. It shows that the real engine
// loads the mod and calls its hooks. What the mod does in each case is in test/mod.test.ts.
import { expect, mock, test } from "claude-code/testing";

const HUB = "https://hub.dt.in.th";

test("a session pairs, a message starts a turn, and the answer goes back", async ($, on) => {
  const clock = mock.clock(on);
  mock.store(on, {});
  const turns: string[] = [];
  const answers: unknown[] = [];
  const tokens = new Set<string | undefined>();
  let call: { id: string; text: string } | null = { id: "c1", text: "The user wrote: mango" };
  on("session.start", () => ({ cwd: "/work" }));
  on("session.id", () => ({ value: "0f9a1c2e-1111-4222-8333-abcdefabcdef" }));
  on("session.cwd", () => ({ value: "/work" }));
  on("command.register", () => ({ value: undefined }));
  on("tool.register", () => ({ value: undefined }));
  on("ui.status", () => ({ value: undefined }));
  on("ui.log", () => ({ value: undefined }));
  on("process.run", () => ({ value: { exitCode: 0, stdout: "homelab\n", stderr: "" } }));
  on("prompt.submit", ($, e) => {
    turns.push(e.text);
    return { text: e.text };
  });
  on("http.fetch", ($, e) => {
    const body = JSON.parse(e.init.body);
    const reply = (value: unknown) => ({
      value: { status: 200, ok: true, headers: {}, text: JSON.stringify(value) },
    });
    if (e.url === `${HUB}/session/ask`) return reply({ code: "ABC234", token: "hub_secret" });
    tokens.add(e.init.headers.authorization);
    if (e.url === `${HUB}/session/answer`) {
      answers.push(body);
      return reply({ text: "Posted." });
    }
    if (body.done) call = null;
    // Without a real clock, the hub can't hold a question open.
    if (body.agent !== null && call === null) return reply({ state: "elsewhere" });
    return reply({ state: "paired", agent: "hub-2", call: body.agent === null ? null : call });
  });

  await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });
  const said = await $.command.run({ command: "hub", args: "" });
  expect(said.text).toContain(`${HUB}/pair/ABC234`);
  await clock.advance(3000);
  expect(turns).toEqual(["The user wrote: mango"]);

  const answer = await $.tool.call({
    tool: "mcp__hub-channel__answer",
    channel: "one",
    text: "mango",
  });
  expect(answer.result).toBe("Posted.");
  expect(answers).toEqual([{ channel: "one", text: "mango" }]);
  await clock.advance(60000);
  expect(turns).toHaveLength(1);
  expect([...tokens]).toEqual(["Bearer hub_secret"]);
  expect((await $.command.run({ command: "hub", args: "" })).text).toContain(
    "this session is hub-2",
  );
});
