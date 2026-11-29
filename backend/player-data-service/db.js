// All SQL for the Player Data Service lives in this module (parameterized queries only).
// Uses Node's built-in SQLite (node:sqlite), so there is nothing native to install.
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DB_FILE = process.env.DB_FILE || path.join(here, "data", "players.db");
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const GAME_STATS = {
  maze_win: { column: "maze_wins", field: "mazeWins" },
  mob_arena_wave_win: { column: "mob_arena_waves_won", field: "mobArenaWavesWon" },
  game_death: { column: "game_deaths", field: "gameDeaths" },
  platform_runner_land: { column: "platform_runner_lands", field: "platformRunnerLands" }
};
export const EVENT_TYPES = ["position", "block_placed", "block_broken", "entity_kill", ...Object.keys(GAME_STATS)];
const eventColumnsSql = `
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (${EVENT_TYPES.map(type => `'${type}'`).join(",")})),
  x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
  created_at TEXT NOT NULL,
  event_key TEXT
`;

const db = new DatabaseSync(DB_FILE);
db.exec("PRAGMA foreign_keys = ON");

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE CHECK (length(trim(username)) > 0),
      password_hash TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game TEXT NOT NULL DEFAULT 'home-world',
      started_at TEXT NOT NULL,
      ended_at TEXT,
      duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes >= 0)
    );
    CREATE TABLE IF NOT EXISTS events (${eventColumnsSql});
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id);
    CREATE TABLE IF NOT EXISTS world_blocks (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      x INTEGER NOT NULL, y INTEGER NOT NULL, z INTEGER NOT NULL,
      block_id INTEGER NOT NULL CHECK (block_id >= 0 AND block_id <= 23),
      PRIMARY KEY (user_id, x, y, z)
    );
  `);
  // Older databases were created before logins existed: add the column if it is missing.
  const columns = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!columns.includes("password_hash")) db.exec("ALTER TABLE users ADD COLUMN password_hash TEXT");
  const eventColumns = db.prepare("PRAGMA table_info(events)").all().map(c => c.name);
  if (!eventColumns.includes("event_key")) db.exec("ALTER TABLE events ADD COLUMN event_key TEXT");
  db.exec("BEGIN");
  try {
    let addedStats = false;
    for (const { column } of Object.values(GAME_STATS)) {
      if (!columns.includes(column)) {
        db.exec(`ALTER TABLE users ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0 CHECK (${column} >= 0)`);
        addedStats = true;
      }
    }
    // SQLite cannot alter a CHECK constraint; rebuild the old events table in place.
    const eventSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'events'").get().sql;
    if (!Object.keys(GAME_STATS).every(type => eventSchema.includes(`'${type}'`))) {
      const lastEventId = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get()?.seq || 0;
      db.exec(`
        CREATE TABLE events_migrated (${eventColumnsSql});
        INSERT INTO events_migrated (id, session_id, type, x, y, z, created_at, event_key)
          SELECT id, session_id, type, x, y, z, created_at, event_key FROM events;
        DROP TABLE events;
        ALTER TABLE events_migrated RENAME TO events;
      `);
      db.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'events'").run(lastEventId);
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_event_key ON events(session_id, event_key) WHERE event_key IS NOT NULL;
    `);
    if (addedStats) {
      for (const user of db.prepare("SELECT id FROM users").all()) syncGameStats(user.id);
    }
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

// Keep stored counters consistent with events, including retries and session deletion.
function syncGameStats(userId) {
  const columns = Object.values(GAME_STATS).map(stat => stat.column).join(", ");
  const counts = Object.keys(GAME_STATS).map(type => `COUNT(CASE WHEN e.type = '${type}' THEN 1 END)`).join(", ");
  db.prepare(`UPDATE users SET (${columns}) = (
    SELECT ${counts} FROM events e JOIN sessions s ON s.id = e.session_id WHERE s.user_id = users.id
  ) WHERE id = ?`).run(userId);
}

export function resetSchema() {
  db.exec("DROP TABLE IF EXISTS world_blocks; DROP TABLE IF EXISTS events; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS users;");
  initSchema();
}

initSchema();

const toSession = (r) => r && ({
  id: r.id, userId: r.user_id, game: r.game, startedAt: r.started_at,
  endedAt: r.ended_at, durationMinutes: r.duration_minutes
});
const toEvent = (r) => ({ id: r.id, sessionId: r.session_id, type: r.type, x: r.x, y: r.y, z: r.z, createdAt: r.created_at });
const toUser = (r) => r && ({ id: r.id, username: r.username, createdAt: r.created_at });

// ---- users ----
export const listUsers = () => db.prepare("SELECT * FROM users ORDER BY id").all().map(toUser);
export const getUser = (id) => toUser(db.prepare("SELECT * FROM users WHERE id = ?").get(id));
export const getUserByUsername = (name) => toUser(db.prepare("SELECT * FROM users WHERE username = ?").get(name));
export function createUser(username, passwordHash = null) {
  const info = db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)")
    .run(username, passwordHash, new Date().toISOString());
  return getUser(Number(info.lastInsertRowid));
}
// Returns { id, username, passwordHash } for logins, or undefined if the user does not exist.
export function getCredentials(username) {
  const r = db.prepare("SELECT id, username, password_hash FROM users WHERE username = ?").get(username);
  return r && { id: r.id, username: r.username, passwordHash: r.password_hash };
}

// ---- sessions (full CRUD) ----
export function createSession(userId, game = "home-world", startedAt = new Date().toISOString()) {
  const info = db.prepare("INSERT INTO sessions (user_id, game, started_at) VALUES (?, ?, ?)").run(userId, game, startedAt);
  return getSession(Number(info.lastInsertRowid));
}
export const getSession = (id) => toSession(db.prepare("SELECT * FROM sessions WHERE id = ?").get(id));
export function listSessions({ userId, limit = 50, offset = 0 } = {}) {
  const rows = userId
    ? db.prepare("SELECT * FROM sessions WHERE user_id = ? ORDER BY started_at DESC LIMIT ? OFFSET ?").all(userId, limit, offset)
    : db.prepare("SELECT * FROM sessions ORDER BY started_at DESC LIMIT ? OFFSET ?").all(limit, offset);
  return rows.map(toSession);
}
export function endSession(id, endedAt) {
  const s = getSession(id);
  const minutes = Math.max(0, Math.round((new Date(endedAt) - new Date(s.startedAt)) / 60000));
  db.prepare("UPDATE sessions SET ended_at = ?, duration_minutes = ? WHERE id = ?").run(endedAt, minutes, id);
  return getSession(id);
}
export function deleteSession(id) {
  const session = getSession(id);
  if (!session) return false;
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    syncGameStats(session.userId);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return true;
}

// ---- events ----
export function addEvents(sessionId, events) {
  const stmt = db.prepare("INSERT INTO events (session_id, type, x, y, z, created_at, event_key) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING");
  const counts = Object.fromEntries(Object.keys(GAME_STATS).map(type => [type, 0]));
  let saved = 0;
  db.exec("BEGIN");
  try {
    for (const e of events) {
      const changes = Number(stmt.run(sessionId, e.type, e.x, e.y, e.z, e.timestamp || new Date().toISOString(), e.eventId ?? null).changes);
      saved += changes;
      if (Object.hasOwn(counts, e.type)) counts[e.type] += changes;
    }
    // Increment only newly inserted outcomes; movement batches need no counter update.
    if (Object.values(counts).some(count => count > 0)) {
      const updates = Object.values(GAME_STATS).map(({ column }) => `${column} = ${column} + ?`).join(", ");
      db.prepare(`UPDATE users SET ${updates} WHERE id = (SELECT user_id FROM sessions WHERE id = ?)`)
        .run(...Object.values(counts), sessionId);
    }
    db.exec("COMMIT");
  } catch (err) { db.exec("ROLLBACK"); throw err; }
  return saved;
}
export const listEvents = (sessionId, limit = 200) =>
  db.prepare("SELECT * FROM events WHERE session_id = ? ORDER BY id LIMIT ?").all(sessionId, limit).map(toEvent);

export const getWorldBlocks = userId => db.prepare(
  "SELECT x, y, z, block_id AS blockId FROM world_blocks WHERE user_id = ? ORDER BY x, y, z"
).all(userId);

export function saveWorldBlocks(userId, blocks) {
  const upsert = db.prepare(`INSERT INTO world_blocks (user_id, x, y, z, block_id) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, x, y, z) DO UPDATE SET block_id = excluded.block_id`);
  db.exec("BEGIN");
  try {
    for (const b of blocks) upsert.run(userId, b.x, b.y, b.z, b.blockId);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return blocks.length;
}

// ---- statistics (plain SQL aggregates) ----
export function getUserStats(userId, breakAfterMinutes = 60) {
  const totals = db.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(duration_minutes), 0) AS minutes FROM sessions WHERE user_id = ? AND ended_at IS NOT NULL"
  ).get(userId);
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const recent = db.prepare(
    "SELECT COALESCE(SUM(duration_minutes), 0) AS minutes FROM sessions WHERE user_id = ? AND ended_at IS NOT NULL AND started_at >= ?"
  ).get(userId, since).minutes;
  const byType = db.prepare(
    "SELECT e.type AS type, COUNT(*) AS n FROM events e JOIN sessions s ON s.id = e.session_id WHERE s.user_id = ? GROUP BY e.type"
  ).all(userId);
  const count = (t) => Number(byType.find((r) => r.type === t)?.n || 0);
  const breakReminder = recent >= breakAfterMinutes;
  const gameStats = db.prepare(`SELECT ${Object.values(GAME_STATS)
    .map(({ column, field }) => `${column} AS ${field}`).join(", ")} FROM users WHERE id = ?`).get(userId);
  return {
    userId,
    totalSessions: Number(totals.n),
    totalPlaytimeMinutes: Number(totals.minutes),
    averageSessionMinutes: totals.n ? Math.round(Number(totals.minutes) / Number(totals.n)) : 0,
    playtimeLast24hMinutes: Number(recent),
    blocksPlaced: count("block_placed"),
    blocksBroken: count("block_broken"),
    entityKills: count("entity_kill"),
    positionSamples: count("position"),
    ...gameStats,
    blocksInWorld: Number(db.prepare("SELECT COUNT(*) AS n FROM world_blocks WHERE user_id = ? AND block_id != 0").get(userId).n),
    breakReminder,
    breakReminderMessage: breakReminder
      ? `You have played ${recent} minutes in the last 24 hours. Consider taking a break!` : null
  };
}
