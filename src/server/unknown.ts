/** Safe ways into data that the type checker knows nothing about: JSON and database rows. */

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const objectOr = (value: unknown): Json | null => (isObject(value) ? value : null);
export const stringOr = (value: unknown): string => (typeof value === "string" ? value : "");

/** One of the listed words. Anything else means that the file and the code disagree. */
export function oneOf<const T extends string>(value: unknown, words: readonly T[]): T {
  const word = words.find((candidate) => candidate === value);
  if (word === undefined) throw new Error(`hub.db holds ${JSON.stringify(value)}`);
  return word;
}
