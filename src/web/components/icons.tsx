/** The few icons that the page needs, drawn on a 20 by 20 grid. */
import type { ReactNode } from "react";

function icon(children: ReactNode) {
  return function Icon() {
    return (
      <svg
        className="icon"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {children}
      </svg>
    );
  };
}

export const BackIcon = icon(<path d="M12 4 6 10l6 6" />);
export const PlusIcon = icon(<path d="M10 4v12M4 10h12" />);
export const DoneIcon = icon(<path d="m4 10.5 4 4 8-9" />);
export const MoreIcon = icon(<path d="M4.5 10h.01M10 10h.01M15.5 10h.01" strokeWidth="2.6" />);
export const LockIcon = icon(
  <>
    <rect x="4.5" y="9" width="11" height="7.5" rx="1.5" />
    <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
  </>,
);
export const OutIcon = icon(<path d="M11 4h5v5M16 4l-7 7M8 5H4v11h11v-4" />);
export const DownIcon = icon(<path d="M10 4v12M5 11l5 5 5-5" />);
