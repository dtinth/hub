import { SITE_NAMES } from "../../shared/threads.ts";
import { OutIcon } from "./icons.tsx";

/**
 * Stands where the message box is on GitHub. Posting on dev-null.sh takes an SSH key that could also
 * push code, so the hub doesn't have one, and this person answers on the site.
 */
export function AnswerOnSite({ url }: { url: string }) {
  return (
    <div className="composer on-site">
      <span className="where">Your answer shows up here soon after you post it.</span>
      <a className="button primary" href={url} target="_blank" rel="noopener noreferrer">
        Answer on {SITE_NAMES.devnull} <OutIcon />
      </a>
    </div>
  );
}
