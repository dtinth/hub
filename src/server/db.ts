/**
 * The hub's SQLite file, through Node's own module.
 *
 * GitHub and dev-null.sh keep the real conversations. What only the hub knows is the channels, whose
 * turn it is, how far this person has read, and the outbox.
 */
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

/**
 * Each entry brings the file one version up, and `user_version` says how many have run. Add to the
 * end and never change an entry that has shipped.
 *
 * Agents will answer through the hub too, and the outbox takes their messages already: `sender_kind`
 * is `agent` and `sender` its name.
 */
export const MIGRATIONS = [
  `
  CREATE TABLE threads (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('github')),
    key TEXT NOT NULL,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull')),
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
    private INTEGER NOT NULL CHECK (private IN (0, 1)),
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
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    turn TEXT CHECK (turn IN ('agent', 'me')),
    turn_at INTEGER,
    read_upto INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    CHECK (status = 'open' OR turn IS NULL)
  ) STRICT;

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES threads (id),
    external_id TEXT NOT NULL,
    author TEXT NOT NULL,
    author_kind TEXT NOT NULL CHECK (author_kind IN ('me', 'agent', 'other')),
    body TEXT NOT NULL,
    url TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    edited INTEGER NOT NULL DEFAULT 0,
    edited_by TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    UNIQUE (thread_id, external_id),
    CHECK (deleted = 0 OR body = '')
  ) STRICT;
  CREATE INDEX messages_time ON messages (thread_id, created_at);

  CREATE TABLE outbox (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
    sender_kind TEXT NOT NULL CHECK (sender_kind IN ('me', 'agent')),
    sender TEXT NOT NULL,
    body TEXT NOT NULL,
    state TEXT NOT NULL
      CHECK (state IN ('queued', 'sending', 'unsure', 'failed', 'sent')),
    error TEXT,
    external_id TEXT,
    created_at INTEGER NOT NULL,
    attempted_at INTEGER,
    CHECK ((state = 'sent') = (external_id IS NOT NULL)),
    UNIQUE (channel_id, external_id)
  ) STRICT;
  CREATE INDEX outbox_channel ON outbox (channel_id, state);
  `,
  // The doorbell: agents by name, the session each is paired with, and the calls that wake them.
  `
  CREATE TABLE agents (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    place TEXT CHECK (place IN ('cloud', 'box')),
    box TEXT,
    session_id TEXT,
    paired_at INTEGER,
    read_at INTEGER,
    created_at INTEGER NOT NULL,
    CHECK ((place IS NULL) = (session_id IS NULL)),
    CHECK ((place IS NULL) = (paired_at IS NULL)),
    CHECK ((place IS 'box') = (box IS NOT NULL))
  ) STRICT;
  ALTER TABLE channels ADD COLUMN agent_id INTEGER REFERENCES agents (id) ON DELETE SET NULL;
  CREATE INDEX channels_agent ON channels (agent_id);
  -- Whether the channel's agent has been shown this. It is what tells an agent what is new.
  ALTER TABLE messages ADD COLUMN agent_saw INTEGER NOT NULL DEFAULT 0;
  -- 0 when a fetch found the text changed. Anyone with write access may have done that.
  ALTER TABLE messages ADD COLUMN editor_known INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE outbox ADD COLUMN agent_saw INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE wakes (
    id TEXT PRIMARY KEY,
    agent_id INTEGER NOT NULL REFERENCES agents (id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'ringing', 'rung', 'failed', 'read')),
    created_at INTEGER NOT NULL,
    changed_at INTEGER NOT NULL,
    not_before INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    problem TEXT
  ) STRICT;
  CREATE INDEX wakes_agent ON wakes (agent_id, created_at);
  CREATE UNIQUE INDEX wakes_one_waiting ON wakes (agent_id) WHERE state = 'waiting';

  CREATE TABLE keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('connector', 'box')),
    name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    UNIQUE (kind, name)
  ) STRICT;
  `,
  // The boxes that wake sessions. A box is a key of its own, and what the program there last said.
  `
  ALTER TABLE keys ADD COLUMN host TEXT;
  ALTER TABLE keys ADD COLUMN cloud INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE keys ADD COLUMN signed_in INTEGER;
  ALTER TABLE keys ADD COLUMN sign_in_ends_at INTEGER;
  ALTER TABLE keys ADD COLUMN seen_at INTEGER;
  ALTER TABLE wakes ADD COLUMN taken_by INTEGER REFERENCES keys (id) ON DELETE SET NULL;
  -- The session that the box was sent to. The pairing may change while the call is on its way.
  ALTER TABLE wakes ADD COLUMN session_id TEXT;
  `,
  // What lets claw post an agent's answers on this channel's issue, or why claw gave none. A pass
  // is no use without EVENT_SECRET, so a copy of this file can't post.
  `
  ALTER TABLE channels ADD COLUMN pass TEXT;
  ALTER TABLE channels ADD COLUMN pass_problem TEXT;
  `,
  // What a call brings to a session, to count as heard once the session has it.
  `
  ALTER TABLE wakes ADD COLUMN handed TEXT NOT NULL DEFAULT '{"messages":[],"outbox":[]}';
  `,
  // Pairing by code. The hash is that of the token, which opens nothing until the code is approved.
  `
  CREATE TABLE pairings (
    code TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('session', 'box')),
    hash TEXT NOT NULL UNIQUE,
    box TEXT NOT NULL,
    session_id TEXT,
    folder TEXT,
    created_at INTEGER NOT NULL,
    CHECK ((kind = 'session') = (session_id IS NOT NULL))
  ) STRICT;
  -- A session with the mod has a token of its own, and says so again and again that it listens.
  ALTER TABLE agents ADD COLUMN token_hash TEXT CHECK (token_hash IS NULL OR place = 'box');
  ALTER TABLE agents ADD COLUMN heard_at INTEGER;
  CREATE UNIQUE INDEX agents_token ON agents (token_hash) WHERE token_hash IS NOT NULL;
  `,
  // Threads on dev-null.sh, which have no repository or number. Their key is the ID of the commit
  // that the channel starts at. SQLite can't loosen a column, so the table is made again.
  `
  CREATE TABLE new_threads (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('github', 'devnull')),
    key TEXT NOT NULL,
    repo TEXT,
    number INTEGER,
    kind TEXT CHECK (kind IN ('issue', 'pull')),
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
    private INTEGER NOT NULL CHECK (private IN (0, 1)),
    updated_at INTEGER NOT NULL,
    last_activity_at INTEGER,
    last_author TEXT,
    last_excerpt TEXT,
    synced_at INTEGER,
    UNIQUE (source, key),
    CHECK ((source = 'github') = (repo IS NOT NULL)),
    CHECK ((source = 'github') = (number IS NOT NULL)),
    CHECK ((source = 'github') = (kind IS NOT NULL))
  ) STRICT;
  INSERT INTO new_threads (id, source, key, repo, number, kind, title, url, state, private,
      updated_at, last_activity_at, last_author, last_excerpt, synced_at)
    SELECT id, source, key, repo, number, kind, title, url, state, private,
      updated_at, last_activity_at, last_author, last_excerpt, synced_at FROM threads;
  DROP TABLE threads;
  ALTER TABLE new_threads RENAME TO threads;
  CREATE INDEX threads_activity ON threads (last_activity_at);
  ALTER TABLE messages ADD COLUMN images TEXT NOT NULL DEFAULT '[]';
  -- The commit that an agent's answer goes under. It has to stay the same when the hub tries again.
  ALTER TABLE outbox ADD COLUMN reply_to TEXT;
  `,
];

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000");
  // A migration may make a table again that others point to. That only works with this off, and
  // SQLite ignores the switch inside a transaction.
  db.exec("PRAGMA foreign_keys = OFF");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  const version = Number(db.prepare("PRAGMA user_version").get()?.["user_version"] ?? 0);
  if (version > MIGRATIONS.length) {
    throw new Error("hub.db was written by a newer version of the hub.");
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[next]!);
      if (db.prepare("PRAGMA foreign_key_check").all().length > 0) {
        throw new Error(`Bringing hub.db to version ${next + 1} would leave loose ends in it.`);
      }
      db.exec(`PRAGMA user_version = ${next + 1}`);
    });
  }
  db.exec("PRAGMA foreign_keys = ON");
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
