/**
 * The hub's SQLite file, through Node's own module.
 *
 * GitHub keeps the real conversation. What only the hub knows is the channels, whose turn it is,
 * how far this person has read, and the outbox.
 */
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

/**
 * Each entry brings the file one version up, and `user_version` says how many have run. Add to the
 * end and never change an entry that has shipped.
 *
 * Still to come, each in an entry of its own: topics and rings (the doorbell), and paired sessions,
 * which stay paired for good, with the channels each may use. Agents will answer through the hub
 * then, and the outbox takes their messages already: `sender_kind` is `agent` and `sender` its name.
 */
const MIGRATIONS = [
  `
  CREATE TABLE threads (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    key TEXT NOT NULL,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    state TEXT NOT NULL,
    private INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_activity_at INTEGER,
    last_author TEXT,
    last_excerpt TEXT,
    synced_at INTEGER,
    UNIQUE (source, key)
  ) STRICT;
  CREATE INDEX threads_activity ON threads (last_activity_at);

  CREATE TABLE channels (
    id TEXT PRIMARY KEY,
    thread_id INTEGER NOT NULL UNIQUE REFERENCES threads (id),
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    turn TEXT,
    turn_at INTEGER,
    read_upto INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads (id),
    external_id TEXT NOT NULL,
    author TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    edited INTEGER NOT NULL DEFAULT 0,
    edited_by TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    UNIQUE (thread_id, external_id)
  ) STRICT;
  CREATE INDEX messages_time ON messages (thread_id, created_at);

  CREATE TABLE outbox (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
    sender_kind TEXT NOT NULL,
    sender TEXT NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL,
    error TEXT,
    external_id TEXT,
    created_at INTEGER NOT NULL,
    attempted_at INTEGER
  ) STRICT;
  CREATE INDEX outbox_channel ON outbox (channel_id, state);
  `,
];

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  const version = Number(db.prepare("PRAGMA user_version").get()?.["user_version"] ?? 0);
  if (version > MIGRATIONS.length) {
    throw new Error("hub.db was written by a newer version of the hub.");
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[next]!);
      db.exec(`PRAGMA user_version = ${next + 1}`);
    });
  }
  return db;
}

/** Runs `fn` as one unit: all of its writes are kept, or none. Don't nest it. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
