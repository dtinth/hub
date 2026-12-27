/** Which screen is open, kept in the address so that links and the back button work. */
import { atom } from "nanostores";
import { parseThreadRef, type ThreadRef } from "../shared/text.ts";

export type Route =
  | { screen: "list" }
  | { screen: "new" }
  | { screen: "connections" }
  | { screen: "channel"; id: string }
  /** An address copied from GitHub or claw with only the host changed. */
  | { screen: "thread"; ref: ThreadRef };

export function parseRoute(path: string): Route {
  const channel = path.match(/^\/c\/([\w-]+)$/);
  if (channel) return { screen: "channel", id: channel[1]! };
  if (path === "/new") return { screen: "new" };
  if (path === "/connections") return { screen: "connections" };
  const ref = parseThreadRef(path);
  return ref ? { screen: "thread", ref } : { screen: "list" };
}

export const $route = atom<Route>(parseRoute(location.pathname));

export function openPath(path: string, replace = false): void {
  if (path !== location.pathname) {
    if (replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
  }
  $route.set(parseRoute(path));
}

export function followHistory(): () => void {
  const update = () => $route.set(parseRoute(location.pathname));
  addEventListener("popstate", update);
  return () => removeEventListener("popstate", update);
}
