import { memo, useMemo } from "react";
import type { AuthorKind } from "../../shared/types.ts";
import { renderMarkdown } from "../markdown.ts";

/** `memo` keeps pictures and selections in place while the page checks for news. */
export const Markdown = memo(function Markdown(props: {
  text: string;
  repo: string;
  author: AuthorKind;
}) {
  const { text, repo, author } = props;
  const html = useMemo(() => renderMarkdown(text, repo, author), [text, repo, author]);
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
});
