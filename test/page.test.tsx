// @vitest-environment jsdom
import { beforeAll, describe, expect, test } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MessageView, ThreadView } from "../src/shared/types.ts";
import { ago, silence, since } from "../src/web/time.ts";

let render: (typeof import("../src/web/markdown.ts"))["renderMarkdown"];
let renderPlain: (typeof import("../src/web/markdown.ts"))["renderPlain"];
beforeAll(async () => {
  ({ renderMarkdown: render, renderPlain } = await import("../src/web/markdown.ts"));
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

  test("line breaks and tables survive", () => {
    expect(render("a\nb", "a/b", "me")).toMatch(/a<br>\n?b/);
    expect(render("| a |\n| - |\n| b |", "a/b", "me")).toContain("<table>");
  });

  test("a line with an indent or a mark keeps both apart from its text, so it can wrap", () => {
    const leads = (body: string) => {
      const holder = document.createElement("div");
      holder.innerHTML = render(body, "a/b", "me");
      return [...holder.querySelectorAll(".lead")].map((lead) => [
        lead.textContent,
        lead.nextElementSibling?.textContent,
      ]);
    };
    expect(leads("■ **a**\n\u3000→ b #7\n\u3000\u3000※ c")).toEqual([
      ["■ ", "a"],
      ["\u3000→ ", "b #7"],
      ["\u3000\u3000※ ", "c"],
    ]);
    expect(leads("**◆ a**\n&nbsp; &nbsp; ① b\nplain")).toEqual([
      ["◆ ", "a"],
      ["\u00a0 \u00a0 ① ", "b"],
    ]);
    expect(leads("\u3000no mark\n\n- ② in a list")).toEqual([
      ["\u3000", "no mark"],
      ["② ", "in a list"],
    ]);
    expect(render("**■ a**", "a/b", "me")).toContain("<strong>■ </strong>");
    expect(leads("a → b\n→1")).toEqual([]);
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

describe("plain text, as on dev-null.sh", () => {
  test("nothing in plain text is markup, and Markdown stays as it was typed", () => {
    const html = renderPlain("<img src=x onerror=alert(1)> **b** # 1\n1. one\n\n&amp; [a](b)");
    expect(html).toBe(
      "<p>&lt;img src=x onerror=alert(1)&gt; **b** # 1<br>1. one</p><p>&amp;amp; [a](b)</p>",
    );
  });

  test("addresses, names and code are marked up, and a full stop isn't part of an address", () => {
    const html = renderPlain("See https://x.test/a?b=1. (@dtinth-bot) me@x.test `@no https://x`");
    expect(html).toContain(
      '<a href="https://x.test/a?b=1" target="_blank" rel="noopener noreferrer">https://x.test/a?b=1</a>. (',
    );
    expect(html).toContain('href="https://dev-null.sh/@dtinth-bot"');
    expect(html).toContain("me@x.test <code>@no https://x</code>");
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(renderPlain('https://x.test/"onmouseover=alert(1)')).not.toMatch(/<a [^>]*onmouse/);
  });

  test("a block of code keeps its lines, and marked lines wrap under their text", () => {
    expect(renderPlain("Run:\n```sh\na <b\n\n  c\n```\nThen look")).toBe(
      '<p>Run:</p><pre tabindex="0"><code>a &lt;b\n\n  c</code></pre><p>Then look</p>',
    );
    expect(renderPlain("◆ Done\n\u3000→ tests pass")).toContain(
      '<span class="lead">\u3000→ </span>',
    );
  });
});

test("pictures on dev-null.sh show, but a stranger's don't load by themselves", async () => {
  const { Message } = await import("../src/web/components/Message.tsx");
  const thread = { source: "devnull", root: "x", url: "https://dev-null.sh/x" } as ThreadView;
  const show = (authorKind: MessageView["authorKind"]) => {
    const images = ["https://img.test/1.png", "https://img.test/2.png"];
    const message = { id: 1, authorKind, author: "a", body: "", images, createdAt: 1 };
    return renderToStaticMarkup(<Message message={message as MessageView} thread={thread} />);
  };
  expect(show("me").match(/<img src="https:\/\/img\.test\/\d\.png"/g)).toHaveLength(2);
  expect(show("other")).not.toContain("<img");
  expect(show("other")).toContain(">Picture 2</a>");
});

test("times are short", () => {
  const now = new Date(2026, 11, 25, 12).getTime();
  const hour = 3_600_000;
  expect(ago(now - 30_000, now)).toBe("now");
  expect(ago(now - 5 * 60_000, now)).toBe("5m");
  expect(ago(now - 30 * hour, now)).toBe("1d");
  expect(since(now - 5 * 60_000, now)).toBe("5m ago");
  expect(since(now - 22 * 24 * hour, now)).toBe("on Dec 3");
  expect(silence(now - 5 * hour, now)).toBeNull();
  expect(silence(now - 7 * hour, now)).toBe("7 hours");
  expect(silence(now - 72 * hour, now)).toBe("3 days");
});
