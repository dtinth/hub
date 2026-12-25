// @vitest-environment jsdom
import { beforeAll, describe, expect, test } from "vite-plus/test";
import { ago, silence } from "../src/web/time.ts";

let render: (typeof import("../src/web/markdown.ts"))["renderMarkdown"];
beforeAll(async () => {
  ({ renderMarkdown: render } = await import("../src/web/markdown.ts"));
});

describe("comment text", () => {
  test("nothing in a comment can run or restyle the page", () => {
    const html = render(
      '<img src=x onerror=alert(1)><script>alert(1)</script><style>*{}</style><a href="javascript:alert(1)">x</a><form action="/api"><button>Approve</button></form><b style="position:fixed" class="button">y</b>',
      "a/b",
      "agent",
    );
    expect(html).not.toMatch(/onerror|<script|<style|javascript:|<form|<button|style=|class=/i);
    expect(html).toContain("<b>y</b>");
  });

  test("line breaks, tables and full-width indents survive", () => {
    expect(render("■ a\n\u3000→ b", "a/b", "me")).toMatch(/■ a<br>\n?\u3000→ b/);
    expect(render("| a |\n| - |\n| b |", "a/b", "me")).toContain("<table>");
  });

  test("names and numbers become links, but not in code", () => {
    const html = render("@dtinth-claw see #7, a/c#8 and `#9 @x`, me@x.test", "a/b", "agent");
    expect(html).toContain('href="https://github.com/dtinth-claw"');
    expect(html).toContain('href="https://github.com/a/b/issues/7"');
    expect(html).toContain('href="https://github.com/a/c/issues/8"');
    expect(html).toContain("<code>#9 @x</code>");
    expect(html).not.toContain("issues/9");
  });

  test("a stranger's picture doesn't load by itself", () => {
    const picture = "![cat](https://tracker.test/cat.png)";
    expect(render(picture, "a/b", "agent")).toContain("<img");
    expect(render(picture, "a/b", "other")).not.toContain("<img");
    expect(render(picture, "a/b", "other")).toContain('href="https://tracker.test/cat.png"');
    const hosted = "![x](https://user-images.githubusercontent.com/1.png)";
    expect(render(hosted, "a/b", "other")).toContain("<img");
    expect(render("![x](https://evilgithub.com/1.png)", "a/b", "other")).not.toContain("<img");
  });
});

test("times are short", () => {
  const now = new Date(2026, 11, 25, 12).getTime();
  const hour = 3_600_000;
  expect(ago(now - 30_000, now)).toBe("now");
  expect(ago(now - 5 * 60_000, now)).toBe("5m");
  expect(ago(now - 30 * hour, now)).toBe("1d");
  expect(silence(now - 5 * hour, now)).toBeNull();
  expect(silence(now - 7 * hour, now)).toBe("7 hours");
  expect(silence(now - 72 * hour, now)).toBe("3 days");
});
