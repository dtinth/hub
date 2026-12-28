import { memo, useMemo } from "react";
import type { AuthorKind } from "../../shared/types.ts";
import { renderMarkdown, renderPlain } from "../markdown.ts";

/** `memo` keeps pictures and selections in place while the page checks for news. */
export const Markdown = memo(function Markdown(props: {
  text: string;
  /** Null for plain text, as on dev-null.sh. */
  repo: string | null;
  author: AuthorKind;
}) {
  const { text, repo, author } = props;
  const html = useMemo(
    () => (repo === null ? renderPlain(text) : renderMarkdown(text, repo, author)),
    [text, repo, author],
  );
  return <div className="markdown" dangerouslySetInnerHTML={{ __html: html }} />;
});
