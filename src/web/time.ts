/** Times in the reader's own zone and way of writing them. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `now`, `5m`, `3h`, `2d`, then a date. */
export function ago(at: number, now: number): string {
  const passed = Math.max(0, now - at);
  if (passed < MINUTE) return "now";
  if (passed < HOUR) return `${Math.floor(passed / MINUTE)}m`;
  if (passed < DAY) return `${Math.floor(passed / HOUR)}h`;
  if (passed < 7 * DAY) return `${Math.floor(passed / DAY)}d`;
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** The same inside a sentence: `just now`, `5m ago`, `on Dec 3`. */
export function since(at: number, now: number): string {
  if (now - at < MINUTE) return "just now";
  return now - at < 7 * DAY ? `${ago(at, now)} ago` : `on ${ago(at, now)}`;
}

/** `2:05 PM` today, and with the date on any other day. */
export function clock(at: number, now: number): string {
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  const date = new Date(at);
  if (date.toDateString() === new Date(now).toDateString()) {
    return date.toLocaleTimeString(undefined, time);
  }
  return date.toLocaleString(undefined, { month: "short", day: "numeric", ...time });
}

export function fullTime(at: number): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" });
}

const SILENT_MS = 6 * HOUR;

/** How long an agent has kept quiet on its turn, once that is long enough to wonder about. */
export function silence(at: number | null, now: number): string | null {
  if (at === null || now - at < SILENT_MS) return null;
  const hours = Math.floor((now - at) / HOUR);
  return hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
}
