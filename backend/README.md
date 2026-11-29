# BlockTogether Backend

From the repository root, run `npm run start:services`. The browser calls only the API Gateway at `http://localhost:3000`; it never sends internal service keys. See the [project README](../README.md) for installation and environment configuration.

The Player Data Service owns `player-data-service/data/players.db`, including accounts, world edits, sessions and events. Schema updates run automatically on startup. The old `server.js` on port 3001 is no longer used by the frontend; its data is not automatically migrated. Do not run the seed command against player data you want to keep, since it resets the database.

| Method | Gateway endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Service status |
| POST | `/api/register`, `/api/login` | Accounts; login returns the numeric `user.id` |
| GET, POST | `/api/players/:id/blocks` | Load or upsert world edits (0 preserves removed terrain) |
| POST | `/api/sessions` | Start with `{userId, game: "home-world"}`; returns `id` |
| PATCH | `/api/sessions/:id` | End with `{endedAt}`; record duration |
| POST | `/api/sessions/:id/events` | Record `{events: [...]}`; optional event IDs deduplicate retries |
| GET | `/api/players/:id/stats` | Completed-session playtime, block and movement counts, break reminder |
| POST | `/api/ai/blocks` | Generate block coordinate text from `{prompt}` |

Interactive API documentation is at `http://localhost:3000/docs`. Run `npm run lint:api` to validate the schemas. The isolated gameplay integration test is `node --test tests/gatewayGameplay.test.cjs` from the repository root.

Player stats also include `mazeWins`, `mobArenaWavesWon`, `gameDeaths`, and `platformRunnerLands`.
These are stored in the `users` table as `maze_wins`, `mob_arena_waves_won`, `game_deaths`, and
`platform_runner_lands`, with a default of zero. Existing databases migrate on service startup.
Record one `maze_win`, `mob_arena_wave_win`, `game_death`, or `platform_runner_land` event per
achievement through the session events endpoint. For example:

```json
{"events":[{"type":"maze_win","x":10,"y":1,"z":20,"eventId":"maze-finish-1"}]}
```

Each event adds one to its counter immediately, including during active sessions. Reusing an
`eventId` within a session prevents double counting on retries. Deleting a session removes its
events from these totals, consistent with the other gameplay statistics.

Maze, mob arena, and platform runner send these events through the gateway automatically.
Each game starts a session for the signed-in player, samples changed positions once per second,
and flushes outcomes immediately. Maze wins and arena deaths end the session; leaving,
restarting, or closing the page also ends it. Platform-runner lava falls and chaser captures count
as deaths within the current session. Landings count on non-start platforms when the player
transitions from airborne to grounded. Session cleanup waits up to five seconds on exit, and
unsent events retain their IDs in per-player, per-game browser backups for safe retries.
The API helpers are grouped at the top of each game file; shared request lifecycle code is in
`frontend/game/gameplayApi.mjs` and `frontend/game/gameplayRecorder.mjs`.
