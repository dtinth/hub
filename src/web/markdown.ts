/** Turns a GitHub comment, or the plain text of a dev-null.sh commit, into safe HTML. */
import DOMPurify from "dompurify";
import { Marked } from "marked";
import type { AuthorKind } from "../shared/types.ts";

// GitHub keeps every line break in a comment, which plain Markdown doesn't.
const marked = new Marked({ gfm: true, breaks: true });

/** Hosts that GitHub serves pictures from, so loading one tells nobody else about it. */
const GITHUB_PICTURES = /^https:\/\/([\w-]+\.)*(githubusercontent\.com|github\.com)\//i;

const purify = DOMPurify(window);
let context: { repo: string; trusted: boolean } = { repo: "", trusted: false };

purify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.hasAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
  if (node.tagName === "IMG") {
    node.setAttribute("loading", "lazy");
    const source = node.getAttribute("src") ?? "";
    // GitHub fetches strangers' pictures through its own servers. Here they would load straight
    // from the stranger, who could then see when this page is open. So they become links.
    if (!context.trusted && !GITHUB_PICTURES.test(source)) {
      const link = document.createElement("a");
      if (/^https:\/\//i.test(source)) link.href = source;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = `Picture: ${node.getAttribute("alt") || source}`;
      node.replaceWith(link);
    }
  }
  if (node.tagName === "INPUT") {
    if (node.getAttribute("type") === "checkbox") node.setAttribute("disabled", "");
    else node.remove();
  }
});

/** Makes `@name` and `#12` into links, outside of code and existing links. */
function linkReferences(root: DocumentFragment, repo: string): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) =>
    node.parentElement?.closest("a, code, pre")
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT,
  );
  const texts: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text) texts.push(walker.currentNode);
  }
  const pattern =
    /(?<![\w@/.-])@([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)(?![\w/-])|(?<![\w/&#])([\w.-]+\/[\w.-]+)?#(\d+)\b/gi;
  for (const text of texts) {
    const parts: (string | Node)[] = [];
    let end = 0;
    for (const match of text.data.matchAll(pattern)) {
      const link = document.createElement("a");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = match[0];
      link.className = match[1] ? "mention" : "reference";
      // GitHub sends /issues/12 on to the pull request when that is what 12 is.
      link.href = match[1]
        ? `https://github.com/${match[1]}`
        : `https://github.com/${match[2] ?? repo}/issues/${match[3]}`;
      parts.push(text.data.slice(end, match.index), link);
      end = match.index + match[0].length;
    }
    if (end > 0) text.replaceWith(...parts, text.data.slice(end));
  }
}

/** Lets the keyboard reach what scrolls sideways. */
function makeWideThingsScroll(root: DocumentFragment): void {
  for (const block of root.querySelectorAll("pre")) block.tabIndex = 0;
  for (const table of root.querySelectorAll("table")) {
    const holder = document.createElement("div");
    holder.className = "wide";
    holder.tabIndex = 0;
    table.replaceWith(holder);
    holder.append(table);
  }
}

/** An indent of full-width or no-break spaces, then a mark such as `■`, `→` or `①`. */
const LEAD =
  /^\n?((?:[\u3000\u00a0][\u3000\u00a0 ]*)?(?:[■□◆◇●○▲△▼▽▶▷★☆→⇒※✓✗•・\u2460-\u2473\u2776-\u277f][\u3000\u00a0 ]+)?)/;

/** Makes a line that opens with an indent or a mark wrap under its text, not under its mark. */
function hangLines(root: DocumentFragment): void {
  for (const block of root.querySelectorAll("p, li, td")) {
    if (block.querySelector("p, ul, ol, pre, blockquote, details, .wide")) continue;
    const lines: Node[][] = [[]];
    for (const node of block.childNodes) {
      if (node instanceof HTMLBRElement) lines.push([]);
      else lines.at(-1)?.push(node);
    }
    const hung = lines.map((nodes) => {
      const line = document.createElement("span");
      line.className = "line";
      const rest = document.createElement("span");
      rest.append(...nodes.map((node) => node.cloneNode(true)));
      const first = document.createTreeWalker(rest, NodeFilter.SHOW_TEXT).nextNode();
      const lead = LEAD.exec(first?.textContent ?? "")?.[1] ?? "";
      if (!(first instanceof Text) || lead === "") {
        line.append(...rest.childNodes);
        return line;
      }
      first.data = first.data.replace(LEAD, "");
      const mark = document.createElement("span");
      mark.className = "lead";
      // A mark written inside bold text stays bold.
      const style = first.parentElement === rest ? mark : first.parentElement?.cloneNode(false);
      if (style && style !== mark) mark.append(style);
      (style ?? mark).textContent = lead;
      line.classList.add("hung");
      line.append(mark, rest);
      return line;
    });
    if (hung.some((line) => line.classList.contains("hung"))) block.replaceChildren(...hung);
  }
}

export function renderMarkdown(body: string, repo: string, author: AuthorKind): string {
  context = { repo, trusted: author !== "other" };
  const fragment = purify.sanitize(marked.parse(body, { async: false }), {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "button", "select", "textarea", "audio", "dialog"],
    FORBID_ATTR: ["style", "class", "id", "name"],
  });
  if (!fragment) return "";
  linkReferences(fragment, repo);
  makeWideThingsScroll(fragment);
  hangLines(fragment);
  const holder = document.createElement("div");
  holder.append(fragment);
  return holder.innerHTML;
}

const FENCE = /^```[^\n]*\n([\s\S]*?)\n?^```[ \t]*$/gm;
/** `code`, an address without the full stop after it, or `@name`: all that dev-null.sh marks up. */
const INLINE =
  /`([^`\n]+)`|(https?:\/\/[^\s<>"]*[^\s<>".,;:!?'()[\]])|(?<![\w@/.-])@([a-z\d][a-z\d-]*)/gi;

function plainLine(line: string): Node[] {
  const parts: Node[] = [];
  let end = 0;
  for (const match of line.matchAll(INLINE)) {
    const [whole, code, address, name] = match;
    const part = document.createElement(code === undefined ? "a" : "code");
    part.textContent = code ?? whole;
    if (part instanceof HTMLAnchorElement) {
      part.href = address ?? `https://dev-null.sh/@${name}`;
      part.target = "_blank";
      part.rel = "noopener noreferrer";
      if (name !== undefined) part.className = "mention";
    }
    parts.push(document.createTextNode(line.slice(end, match.index)), part);
    end = match.index + whole.length;
  }
  return [...parts, document.createTextNode(line.slice(end))];
}

/** Every part is made as text, so nothing in it can become markup. */
export function renderPlain(body: string): string {
  const root = document.createDocumentFragment();
  const addText = (text: string) => {
    for (const paragraph of text.split(/\n[ \t]*\n+/)) {
      if (paragraph.trim() === "") continue;
      const block = document.createElement("p");
      for (const [index, line] of paragraph
        .replace(/^\n+|\s+$/g, "")
        .split("\n")
        .entries()) {
        if (index > 0) block.append(document.createElement("br"));
        block.append(...plainLine(line));
      }
      root.append(block);
    }
  };
  const text = body.replace(/\r\n?/g, "\n");
  let end = 0;
  for (const match of text.matchAll(FENCE)) {
    addText(text.slice(end, match.index));
    const code = document.createElement("code");
    code.textContent = match[1]!;
    const block = document.createElement("pre");
    block.append(code);
    root.append(block);
    end = match.index + match[0].length;
  }
  addText(text.slice(end));
  makeWideThingsScroll(root);
  hangLines(root);
  const holder = document.createElement("div");
  holder.append(root);
  return holder.innerHTML;
}
