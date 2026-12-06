const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const moduleUrl = pathToFileURL(path.resolve(__dirname, '../backend/player-data-service/db.js')).href;

for (const schema of ['new', 'legacy', 'legacy-with-event-keys']) {
  const legacy = schema !== 'new';
  test(`game counters migrate, persist, deduplicate, and follow session deletion (${schema} database)`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blocktogether-game-stats-'));
    const dbFile = path.join(directory, 'players.db');
    const run = script => {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { DatabaseSync } from 'node:sqlite';
        import * as db from ${JSON.stringify(moduleUrl)};
        ${script}
      `], { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr || result.error?.message);
    };
    try {
      if (legacy) {
        const old = new DatabaseSync(dbFile);
        old.exec(`
          CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, created_at TEXT NOT NULL);
          CREATE TABLE sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            game TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, duration_minutes INTEGER
          );
          CREATE TABLE events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            type TEXT NOT NULL CHECK (type IN ('position','block_placed','block_broken','entity_kill')),
            x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL, created_at TEXT NOT NULL
          );
          INSERT INTO users VALUES (1, 'existing', '2026-01-01T00:00:00.000Z');
          INSERT INTO sessions VALUES (1, 1, 'home-world', '2026-01-01T00:00:00.000Z', NULL, NULL);
          INSERT INTO events VALUES (9, 1, 'block_placed', 2, 3, 4, '2026-01-01T00:00:00.000Z');
          INSERT INTO events VALUES (99, 1, 'position', 0, 0, 0, '2026-01-01T00:00:00.000Z');
          DELETE FROM events WHERE id = 99;
        `);
        if (schema === 'legacy-with-event-keys') {
          old.exec(`
            ALTER TABLE events ADD COLUMN event_key TEXT;
            UPDATE events SET event_key = 'old-placement';
            CREATE UNIQUE INDEX idx_event_key ON events(session_id, event_key) WHERE event_key IS NOT NULL;
          `);
        }
        old.close();
      }
      run(`
        const user = db.getUserByUsername('existing') || db.createUser('existing', 'keep-this-hash');
        const other = db.createUser('other');
        const fields = ['mazeWins', 'mobArenaWavesWon', 'gameDeaths', 'platformRunnerLands'];
        const check = (id, expected) => {
          const stats = db.getUserStats(id);
          assert.deepEqual(fields.map(field => stats[field]), expected);
        };
        check(user.id, [0, 0, 0, 0]);
        db.initSchema();
        const connection = new DatabaseSync(process.env.DB_FILE);
        const columns = connection.prepare('PRAGMA table_info(users)').all();
        for (const name of ['maze_wins', 'mob_arena_waves_won', 'game_deaths', 'platform_runner_lands']) {
          assert.equal(columns.find(column => column.name === name).dflt_value, '0');
          assert.equal(columns.find(column => column.name === name).notnull, 1);
        }
        if (${legacy}) {
          assert.equal(db.listEvents(1)[0].id, 9);
          assert.equal(db.listEvents(1)[0].type, 'block_placed');
          assert.equal(db.getUserStats(user.id).blocksPlaced, 1);
          assert.equal(db.getUser(user.id).createdAt, '2026-01-01T00:00:00.000Z');
          if (${schema === 'legacy-with-event-keys'}) {
            assert.equal(db.addEvents(1, [{ type: 'block_placed', x: 2, y: 3, z: 4, eventId: 'old-placement' }]), 0);
          }
        } else {
          assert.equal(db.getCredentials('existing').passwordHash, 'keep-this-hash');
        }
        const types = ['maze_win', 'mob_arena_wave_win', 'game_death', 'platform_runner_land'];
        const events = types.map(type => ({ type, x: 1, y: 2, z: 3, eventId: type }));
        const session = db.createSession(user.id, 'maze');
        assert.equal(db.addEvents(session.id, events), 4);
        if (${legacy}) assert.ok(db.listEvents(session.id)[0].id > 99);
        assert.equal(db.addEvents(session.id, events), 0);
        assert.equal(db.addEvents(session.id, [{ ...events[3], eventId: 'another-land' }]), 1);
        check(user.id, [1, 1, 1, 2]);
        check(other.id, [0, 0, 0, 0]);
        assert.equal(connection.prepare('SELECT platform_runner_lands FROM users WHERE id = ?').get(user.id).platform_runner_lands, 2);
        const second = db.createSession(user.id, 'platform-runner');
        assert.equal(db.addEvents(second.id, events), 4, 'event keys are scoped to a session');
        check(user.id, [2, 2, 2, 3]);
        assert.throws(() => db.addEvents(second.id, [
          { ...events[0], eventId: 'rolled-back' }, { ...events[0], type: 'invalid', eventId: 'invalid' }
        ]));
        check(user.id, [2, 2, 2, 3]);
        assert.equal(db.listEvents(second.id).length, 4);
        db.initSchema();
        check(user.id, [2, 2, 2, 3]);
        assert.equal(db.deleteSession(session.id), true);
        assert.equal(db.deleteSession(session.id), false);
        assert.equal(db.listEvents(session.id).length, 0);
        check(user.id, [1, 1, 1, 1]);
        assert.deepEqual(connection.prepare('PRAGMA foreign_key_check').all(), []);
        connection.close();
      `);
      run(`
        const user = db.getUserByUsername('existing');
        const stats = db.getUserStats(user.id);
        assert.deepEqual([stats.mazeWins, stats.mobArenaWavesWon, stats.gameDeaths, stats.platformRunnerLands], [1, 1, 1, 1]);
        assert.equal(db.addEvents(db.listSessions({ userId: user.id })[0].id,
          [{ type: 'maze_win', x: 0, y: 0, z: 0, eventId: 'maze_win' }]), 0);
        db.resetSchema();
        assert.equal(db.listUsers().length, 0);
        assert.equal(db.getUserStats(db.createUser('after-reset').id).mazeWins, 0);
      `);
    } finally {
      assert.equal(path.dirname(directory), os.tmpdir());
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}
