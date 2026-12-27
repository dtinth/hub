import { useCopy } from "../hooks/useCopy.ts";

/** Text to take somewhere else, shown whole with a button that copies it. */
export function CopyBox({ text, label = "Copy" }: { text: string; label?: string }) {
  const { copied, copy } = useCopy();
  return (
    <div className="copy-box">
      <code>{text}</code>
      <button type="button" className="button small" onClick={() => copy(text)}>
        {copied ? "Copied" : label}
      </button>
    </div>
  );
}
